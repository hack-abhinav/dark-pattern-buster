// Browser test for extension/lookahead/adapters/yatra.js against tests/lookahead/yatra.html.
// Needs Node.js 18+ and Chrome or Chromium 137+ (Extensions.loadUnpacked). Nothing reaches Yatra:
// every request is answered from the fixture. Run from the repo root: node tests/lookahead/yatra.mjs
// CHROME_BIN picks the browser; HEADED=1 shows it (some Chrome installs quit headless runs after ~30 s).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../../', import.meta.url));
const html = await readFile(new URL('yatra.html', import.meta.url), 'utf8');
const profile = await mkdtemp(path.join(tmpdir(), 'dpb-lookahead-test-'));
const executable = process.env.CHROME_BIN || {
  win32: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
}[process.platform] || 'chromium';
const headless = process.env.HEADED === '1' ? [] : ['--headless=new'];
const chrome = spawn(executable, [...headless, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
  '--disable-background-networking', '--no-first-run', '--user-data-dir=' + profile,
  // Safety net: no DNS, so a request the fixture misses fails instead of reaching a real site.
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'], {
  stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true
});
let closing = false;
function abort(message) {
  console.error(message);
  rmSync(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
  process.exit(1);
}
chrome.on('error', (e) => abort('Could not start ' + executable + ' (' + e.message + '). Set CHROME_BIN to Chrome or Chromium 137+.'));
chrome.on('exit', (code, signal) => closing ||
  abort('Chrome exited mid-run (' + (signal || 'code ' + code) + ').' + (headless.length ? ' Try HEADED=1.' : '')));

let seq = 0;
let buffer = '';
const pending = new Map();
const errors = [];
const trace = []; // printed when a case fails
const sessions = new Map(); // targetId → { sessionId, type, url }
const contexts = new Map(); // sessionId → the extension's content-script context id
let extensionId = '';

function send(method, params = {}, sessionId) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
}

// Every new target starts paused until its console is being watched.
async function attached({ sessionId, targetInfo, waitingForDebugger }) {
  sessions.set(targetInfo.targetId, { sessionId, type: targetInfo.type, url: targetInfo.url });
  if (targetInfo.type === 'page') await send('Runtime.enable', {}, sessionId).catch(() => {});
  if (waitingForDebugger) await send('Runtime.runIfWaitingForDebugger', {}, sessionId).catch((e) => trace.push('resume failed ' + e.message));
  trace.push('resumed ' + targetInfo.type + ' ' + targetInfo.url);
}

chrome.stdio[4].setEncoding('utf8');
chrome.stdio[4].on('data', (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf('\0')) >= 0) {
    const event = JSON.parse(buffer.slice(0, index));
    buffer = buffer.slice(index + 1);
    const task = pending.get(event.id);
    if (task) {
      pending.delete(event.id);
      if (event.error) task.reject(Error(event.error.message));
      else task.resolve(event.result);
    } else if (event.method === 'Target.attachedToTarget') {
      trace.push(['attached', event.params.targetInfo.type, event.params.targetInfo.url, event.params.waitingForDebugger].join(' '));
      attached(event.params);
    } else if (event.method === 'Fetch.requestPaused') {
      trace.push('paused ' + event.params.request.url);
      const { requestId, request, resourceType } = event.params;
      const host = new URL(request.url).hostname;
      const doc = resourceType === 'Document' && (host === 'flight.yatra.com' || host === 'secure.yatra.com');
      send('Fetch.fulfillRequest', { requestId, responseCode: doc ? 200 : 404, body: Buffer.from(doc ? html : '').toString('base64'),
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }] }, event.sessionId).catch(() => {});
    } else if (event.method === 'Runtime.executionContextCreated') {
      const c = event.params.context;
      if (c.auxData?.type === 'isolated' && extensionId && String(c.origin).includes(extensionId)) contexts.set(event.sessionId, c.id);
    } else if (event.method === 'Runtime.executionContextsCleared') {
      contexts.delete(event.sessionId);
    } else if (event.method === 'Runtime.exceptionThrown') {
      const d = event.params.exceptionDetails;
      errors.push(d.exception?.description || d.text);
    }
  }
});

async function until(read, description, tries = 400) {
  for (let i = 0; i < tries; i++) {
    const value = await read();
    if (value) return value;
    await delay(250);
  }
  throw Error('Timed out waiting for ' + description);
}
async function evaluate(sessionId, expression, contextId) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, contextId }, sessionId);
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}

const cases = {
  // 30B was suggested and declined; 21B was added by Yatra (pre-selected). Payment Details:
  // ₹10,082 flight price − ₹459 promo + ₹532 convenience fee = You Pay ₹10,155.
  real: { status: 'ok', total: 10155 },
  labels: { status: 'ok', total: 10155 },
  mismatch: { status: 'failed', reason: /payment page is for 6E9999 at 17:10/ }
};

try {
  // Browser-wide interception: a tab the extension opens starts navigating before we can attach to it.
  await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true });
  ({ id: extensionId } = await send('Extensions.loadUnpacked', { path: path.join(root, 'extension') }));
  const worker = await until(() => [...sessions.entries()]
    .find(([, s]) => s.type === 'service_worker' && s.url.includes(extensionId)), 'extension worker');
  const workerId = worker[1].sessionId;
  // The saved traveller profile, as the options page stores it.
  await evaluate(workerId, `chrome.storage.local.set({ 'dpb:traveller': {
    travellers: [{ firstName: 'Demo', lastName: 'Traveller', gender: 'female', dob: '1990-01-01' }],
    email: 'guest@example.invalid', phone: '9000000000', consentAt: new Date().toISOString() } }).then(() => true)`);
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const pageId = (await until(() => sessions.get(targetId), 'results tab')).sessionId;

  for (const [variant, want] of Object.entries(cases)) {
    errors.length = 0;
    contexts.delete(pageId);
    await send('Page.navigate', { url: 'https://flight.yatra.com/air-search-ui/dom2/trigger?v=' + variant }, pageId);
    const agent = (expression) => evaluate(pageId, expression, contexts.get(pageId));
    await until(async () => contexts.has(pageId) &&
      (await agent('window.DPB?.lookahead?.state.status').catch(() => '')) === 'ready', 'Real price button (' + variant + ')');
    assert.deepEqual(await agent('DPB.lookahead.state.flights.map((f) => f.id)'), ['6E-2150@17:10']);
    await agent("DPB.lookahead.start('6E-2150@17:10').then(() => true)");
    const result = await until(() => agent("DPB.lookahead.state.results['6E-2150@17:10'] || null"), 'look-ahead result (' + variant + ')');
    assert.equal(result.status, want.status, variant + ': ' + result.reason + ' (reached ' + result.reachedStep + ')');
    if (want.status === 'ok') {
      assert.equal(result.total, want.total, variant + ' total');
      const line = (re) => result.lines.find((l) => re.test(l.label));
      assert.equal(line(/convenience fee/i)?.amount, 532, variant + ' convenience fee');
      assert.equal(line(/promo/i)?.amount, -459, variant + ' promo discount');
      assert.deepEqual(result.lines.filter((l) => l.preselected).map((l) => [l.label, l.amount]), [['Seat (in flight price)', 413]], variant + ' pre-selected');
      assert.ok(!result.lines.some((l) => l.amount === 9999), variant + ': read the bank offer instead of Payment Details');
    } else {
      assert.match(result.reason, want.reason);
    }
    assert.ok(!JSON.stringify(result).includes('guest@example.invalid'), variant + ': passenger details in the result');
    assert.deepEqual(errors, [], variant + ': page errors');
    console.log(variant + ' passed (' + result.status + (result.total ? ' ₹' + result.total : '') + ', reached ' + result.reachedStep + ')');
  }
} catch (e) {
  if (process.env.TRACE) console.error(trace.filter((t) => !/service_worker|browser_ui|newtab/.test(t)).join('\n'));
  throw e;
} finally {
  closing = true;
  const closed = new Promise((resolve) => chrome.once('exit', resolve));
  await send('Browser.close').catch(() => chrome.kill());
  await closed;
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
}
