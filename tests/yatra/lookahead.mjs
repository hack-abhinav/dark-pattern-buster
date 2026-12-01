// Run with a Chromium build that supports Extensions.loadUnpacked (Chrome 137+).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

const root = fileURLToPath(new URL('../../', import.meta.url));
const html = await readFile(new URL('checkout.html', import.meta.url), 'utf8');
const profile = await mkdtemp(path.join(tmpdir(), 'yatra-lookahead-test-'));
const executable = process.env.CHROME_BIN || {
  win32: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
}[process.platform] || 'chromium';
// HEADED=1 shows the browser. Some Chrome installs quit headless runs after about 30 seconds.
const headless = process.env.HEADED === '1' ? [] : ['--headless=new'];
const chrome = spawn(executable, [...headless, '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
  '--disable-background-networking', '--no-first-run', '--user-data-dir=' + profile], {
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
let variant = '';
function send(method, params = {}, sessionId) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    chrome.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0');
  });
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
    } else if (event.method === 'Fetch.requestPaused') {
      const { requestId, request, resourceType } = event.params;
      const doc = resourceType === 'Document' && new URL(request.url).hostname === 'secure.yatra.com';
      let body = doc ? html : '';
      if (variant === 'mismatch') body = body.replace('IndiGo 6E - 2150', 'IndiGo 6E - 9999');
      if (variant === 'otp') body = body.replace('<b>Travel Insurance</b>', '<b>Travel Insurance</b><input autocomplete="one-time-code">');
      if (variant === 'no-total') body = body.replace("row('You Pay',", "row('Provisional amount',");
      send('Fetch.fulfillRequest', { requestId, responseCode: doc ? 200 : 404, body: Buffer.from(body).toString('base64'),
        responseHeaders: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }] }, event.sessionId).catch(() => {});
    } else if (event.method === 'Runtime.exceptionThrown') {
      const detail = event.params.exceptionDetails;
      errors.push(detail.exception?.description || detail.text);
    }
  }
});
async function until(read, description) {
  for (let i = 0; i < 160; i++) {
    const value = await read();
    if (value) return value;
    await delay(150);
  }
  throw Error('Timed out waiting for ' + description);
}
async function evaluate(sessionId, expression) {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sessionId);
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
const attach = async (targetId) => (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;

try {
  const { id: extensionId } = await send('Extensions.loadUnpacked', { path: path.join(root, 'extension') });
  const worker = await until(async () => (await send('Target.getTargets')).targetInfos
    .find((t) => t.type === 'service_worker' && t.url.includes(extensionId)), 'extension worker');
  const workerId = await attach(worker.targetId);
  const pageTarget = (await send('Target.createTarget', { url: 'about:blank' })).targetId;
  const pageId = await attach(pageTarget);
  await send('Fetch.enable', {}, pageId);
  await send('Runtime.enable', {}, pageId);
  const activeTab = await evaluate(workerId, "chrome.tabs.query({active:true,lastFocusedWindow:true}).then(([t])=>t.id)");
  const readSession = () => evaluate(workerId, "chrome.storage.session.get('yatra:tab:" + activeTab + "').then(Object.values).then(v=>v[0])");
  for (const mode of ['paid', 'skip', 'child', 'manual', 'otp', 'no-total', 'mismatch']) {
    variant = mode;
    const url = mode === 'manual' ? 'https://secure.yatra.com/checkout-ui/dom2/price/?flightIdCSV=DELGOI6E2150CASE' :
      'https://secure.yatra.com/fixture-results?paid=' + Number(mode === 'paid');
    await send('Page.navigate', { url }, pageId);
    let checkoutId = pageId;
    let childTarget;
    if (mode === 'child') {
      await until(async () => {
        try { return await evaluate(pageId, "document.documentElement.dataset.stage === 'fare'"); } catch { return false; }
      }, 'selected fare');
      // Hold the child at about:blank until its network interceptor is ready.
      await evaluate(pageId, "document.querySelector('main button').onclick = () => window.open('about:blank'); true");
    }
    const startMsg = { type: 'yatra:start', suggestedSeats: mode === 'paid',
      profile: mode === 'manual' ? null :
        { first: 'Demo', last: 'Traveller', email: 'guest@example.invalid', phone: '0000000000', gender: 'Female' } };
    const started = await until(async () => {
      try {
        return await evaluate(workerId, 'chrome.tabs.sendMessage(' + activeTab + ',' + JSON.stringify(startMsg) + ')');
      } catch { return false; }
    }, 'content script on fare options');
    assert.equal(started.started, '6E2150 · 17:10');
    if (mode === 'child') {
      // Chrome can require a user gesture for a site's window.open. Exercise
      // the documented Book Now fallback without turning off popup blocking.
      await until(async () => (await readSession())?.actions.includes('book-now'), 'fare selection');
      if (!(await send('Target.getTargets')).targetInfos.some((t) => t.openerId === pageTarget && t.type === 'page')) {
        await send('Runtime.evaluate', { expression: "document.querySelector('main button').click()", userGesture: true }, pageId);
      }
      childTarget = await until(async () => (await send('Target.getTargets')).targetInfos
        .find((t) => t.openerId === pageTarget && t.type === 'page'), 'native checkout tab');
      checkoutId = await attach(childTarget.targetId);
      await send('Fetch.enable', {}, checkoutId);
      await send('Runtime.enable', {}, checkoutId);
      await send('Page.navigate', { url: 'https://secure.yatra.com/checkout-ui/dom2/price/?flightIdCSV=DELGOI6E2150CASE' }, checkoutId);
    }
    if (mode === 'manual') {
      await until(async () => await evaluate(pageId, 'document.documentElement.dataset.stage') === 'guest', 'manual guest form');
      await evaluate(pageId, `for (const i of document.querySelectorAll('input:not([type=radio])')) i.value='Example';
        document.querySelector('input[type=radio]').click(); document.querySelector('main button').click()`);
      await delay(800);
      assert.equal(await evaluate(pageId, 'document.documentElement.dataset.stage'), 'names');
      await evaluate(pageId, "document.querySelector('main button').click()");
    }
    if (mode === 'mismatch' || mode === 'otp' || mode === 'no-total') {
      const stage = { otp: 'insurance', mismatch: 'trip', 'no-total': 'gateway' }[mode];
      await until(async () => {
        try { return await evaluate(pageId, 'document.documentElement.dataset.stage') === stage; } catch { return false; }
      }, stage);
      await delay(1600);
      assert.equal(await evaluate(pageId, 'document.documentElement.dataset.stage'), stage);
      assert.ok(!(await readSession())?.result);
      if (mode === 'otp') assert.equal(await readSession(), undefined);
      if (mode === 'no-total') {
        // Dismiss the unfinished quote using its ordinary panel control.
        const tree = await send('Accessibility.getFullAXTree', {}, pageId);
        const stop = tree.nodes.find((n) => n.role?.value === 'button' && n.name?.value === 'Stop look-ahead');
        assert.ok(stop);
        const { object } = await send('DOM.resolveNode', { backendNodeId: stop.backendDOMNodeId }, pageId);
        await send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: 'function(){this.click()}' }, pageId);
        await until(async () => !(await readSession()), 'cancellation');
      }
    } else {
      const r = await until(async () => { const s = await readSession(); return s?.result && s; }, 'gateway quote (' + mode + ')')
        .catch(async (error) => {
          const s = await readSession();
          throw Error(error.message + ' at ' + await evaluate(checkoutId, 'document.documentElement.dataset.stage') +
            ' after ' + JSON.stringify(s?.actions) + ' ' + errors.join('; '));
        });
      const paid = mode === 'paid';
      assert.equal(r.result.total, paid ? 10643 : 9531);
      assert.equal(r.result.flightPrice, paid ? 10570 : 9669);
      assert.equal(r.result.fee, paid ? 532 : 321);
      assert.equal(r.result.discount, 459);
      assert.equal(r.summary.total, paid ? 10110 : 9209);
      assert.equal(r.summary.addons, paid ? 901 : 0);
      assert.equal(r.summary.seats, paid ? 901 : null);
      assert.ok(!JSON.stringify(r).includes('guest@example.invalid'));
      for (const tab of new Set([pageId, checkoutId])) {
        await until(async () => (await send('Accessibility.getFullAXTree', {}, tab)).nodes
          .some((n) => n.name?.value?.includes(paid ? 'You Pay ₹10,643' : 'You Pay ₹9,531')), 'visible final quote');
      }
      assert.equal(await evaluate(checkoutId, 'document.documentElement.dataset.stage'), 'gateway');
    }
    assert.deepEqual(errors, []);
    console.log(mode + ' passed');
    if (childTarget) await send('Target.closeTarget', { targetId: childTarget.targetId });
  }
} finally {
  closing = true;
  const closed = new Promise((resolve) => chrome.once('exit', resolve));
  await send('Browser.close').catch(() => chrome.kill());
  await closed;
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
}
