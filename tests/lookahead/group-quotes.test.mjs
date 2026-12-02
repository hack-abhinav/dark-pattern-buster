import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const logic = await readFile(new URL('../../extension/lookahead/group-quotes.js', import.meta.url), 'utf8');
const flight = { id: '6E-2150@17:10', flightNo: '6E-2150', departTime: '17:10', groupKey: '6E-2150@17:10|00:05|1 stop' };
const date = '2027-01-05';
const search = 'https://flight.yatra.com/air-search-ui/dom2/trigger?adults=1';
const checkout = 'https://secure.yatra.com/payswift/';
const page = 'chrome-extension://test/group-quote.html';
const profile = {
  consentAt: '2026-12-02T00:00:00Z', email: 'demo@example.invalid', phone: '9876543210',
  travellers: [{ firstName: 'First' }, { firstName: 'Second' }]
};

function setup({ allowIncognito = true, searchUrl = search } = {}) {
  const session = {};
  const removed = [];
  const createdTab = [];
  const createdWindow = [];
  const profileChanged = [];
  const updated = [];
  const visits = [];
  const tabs = new Map([[1, { id: 1, windowId: 1, incognito: false, url: searchUrl }]]);
  const windows = new Map([[1, { id: 1, incognito: false }]]);
  const transcript = [];
  let nextId = 2;
  const windowTabs = (id) => [...tabs.values()].filter((tab) => tab.windowId === id);
  async function createTab({ windowId, url }) {
    const tab = { id: nextId++, windowId, url, incognito: windows.get(windowId).incognito };
    tabs.set(tab.id, tab);
    createdTab.forEach((fn) => fn(tab));
    return tab;
  }
  async function removeTab(id) {
    const tab = tabs.get(id);
    if (!tab) return;
    tabs.delete(id);
    if (tab.incognito && windowTabs(tab.windowId).length === 0) {
      transcript.push('closed:' + tab.windowId);
      windows.delete(tab.windowId);
    }
    removed.forEach((fn) => fn(id));
  }
  async function newWindow(url) {
    const win = { id: nextId++, incognito: true };
    assert.equal([...windows.values()].filter((w) => w.incognito).length, 0);
    windows.set(win.id, win);
    transcript.push('opened:' + win.id);
    createdWindow.forEach((fn) => fn(win));
    return { ...win, tabs: [await createTab({ windowId: win.id, url })] };
  }
  const chrome = {
    runtime: { getURL: () => page },
    extension: { isAllowedIncognitoAccess: async () => allowIncognito },
    storage: {
      onChanged: { addListener: (fn) => profileChanged.push(fn) },
      local: { get: async (key) => ({ [key]: structuredClone(profile) }) },
      session: {
        get: async (key) => ({ [key]: structuredClone(session[key]) }),
        set: async (data) => Object.assign(session, structuredClone(data))
      }
    },
    windows: {
      getAll: async () => [...windows.values()],
      get: async (id) => windows.has(id) ? { ...windows.get(id), tabs: windowTabs(id) } : null,
      create: async ({ url }) => newWindow(url),
      update: async () => {},
      onCreated: { addListener: (fn) => createdWindow.push(fn) }
    },
    tabs: {
      create: createTab,
      get: async (id) => tabs.get(id),
      update: async (id, fields) => {
        const tab = Object.assign(tabs.get(id), fields);
        if (fields.url && tab.incognito) visits.push(new URL(fields.url).hostname);
        if (fields.url) setTimeout(() => updated.forEach((fn) => fn(id, { status: 'complete' }, tab)), 0);
        return tab;
      },
      remove: removeTab,
      sendMessage: async () => ({ ok: true }),
      onCreated: { addListener: (fn) => createdTab.push(fn) },
      onRemoved: { addListener: (fn) => removed.push(fn) },
      onUpdated: {
        addListener: (fn) => updated.push(fn),
        removeListener: (fn) => updated.splice(updated.indexOf(fn), 1)
      }
    }
  };
  const self = {};
  vm.runInNewContext(logic, { self, chrome, URL, setTimeout, clearTimeout });
  const message = (type, tab, args) => self.dpbGroupQuotes.handle({ type, ...args }, { frameId: 0, url: tab.url, tab });
  const panel = () => [...tabs.values()].find((tab) => tab.url === page);
  const quoteTab = () => [...tabs.values()].find((tab) => tab.incognito);
  return {
    open: () => message('group:open', tabs.get(1), { flight, date }),
    start: (args) => message('group:start', panel(), { date, travellers: [0, 1], approved: true, profileVersion: profile.consentAt, ...args }),
    status: () => message('group:status', panel()),
    resume: () => message('group:resume', panel()),
    job: () => message('lookahead:job', quoteTab()),
    pause: () => message('lookahead:done', quoteTab(), { status: 'needs_user', reason: 'OTP' }),
    complete: (count, total, overrides) => message('lookahead:done', { ...quoteTab(), url: checkout }, {
      status: 'ok', total, quote: { count, date, flight: flight.id, currency: 'INR', fare: 'Saver Fare', itinerary: '6E2150', ...overrides }
    }),
    unrelated: () => newWindow('about:blank'),
    addQuoteTab: () => createTab({ windowId: quoteTab().windowId, url: 'about:blank' }),
    revoke: () => profileChanged.forEach((fn) => fn({ 'dpb:traveller': { oldValue: profile } }, 'local')),
    removeTab, quoteTab, transcript, session, visits
  };
}

test('quotes together and each solo in a fresh Incognito session', async () => {
  const run = setup();
  await run.open();
  await run.start();
  for (const [index, total] of [20000, 9800, 9850].entries()) {
    const { job } = await run.job();
    const indices = index === 0 ? [0, 1] : [index - 1];
    assert.deepEqual(Array.from(job.group.indices), indices);
    assert.equal(new URL(run.quoteTab().url).searchParams.get('adults'), String(indices.length));
    assert.equal(job.group.fare, index === 0 ? '' : 'Saver Fare');
    assert.equal(job.group.itinerary, index === 0 ? '' : '6E2150');
    await run.complete(indices.length, total);
  }
  const state = await run.status();
  assert.equal(state.phase, 'done');
  assert.deepEqual(Array.from(state.results, (q) => q.total), [20000, 9800, 9850]);
  assert.deepEqual(run.transcript, ['opened:3', 'closed:3', 'opened:5', 'closed:5', 'opened:7', 'closed:7']);
  assert.doesNotMatch(JSON.stringify(run.session), /First|Second|example\.invalid|travellers|profileVersion/);
});

test("rewrites Yatra's own ADT count for the together and solo searches", async () => {
  const run = setup({ searchUrl: 'https://flight.yatra.com/air-search-ui/dom2/trigger?origin=BLR&ADT=1&CHD=0&INF=0' });
  await run.open();
  await run.start();
  for (const [index, total] of [20000, 9800, 9850].entries()) {
    const url = new URL(run.quoteTab().url);
    assert.equal(url.searchParams.get('ADT'), index === 0 ? '2' : '1');
    assert.equal(url.searchParams.get('CHD'), '0');
    assert.equal(url.searchParams.get('adults'), null);
    await run.complete(index === 0 ? 2 : 1, total);
  }
  assert.equal((await run.status()).phase, 'done');
});

test('each fresh quote session opens the Yatra home page before the search', async () => {
  const run = setup();
  await run.open();
  await run.start();
  for (const [index, total] of [20000, 9800, 9850].entries()) await run.complete(index === 0 ? 2 : 1, total);
  assert.deepEqual(run.visits, ['www.yatra.com', 'flight.yatra.com', 'www.yatra.com', 'flight.yatra.com', 'www.yatra.com', 'flight.yatra.com']);
});

test('requires Incognito access, an empty Incognito session and valid current consent', async () => {
  const denied = setup({ allowIncognito: false });
  await denied.open();
  assert.match((await denied.start()).error, /Allow in Incognito/);
  const run = setup();
  await run.open();
  const existing = await run.unrelated();
  assert.match((await run.start()).error, /Close all Incognito windows/);
  await run.removeTab(existing.tabs[0].id);
  assert.match((await run.start({ approved: false })).error, /approve/);
  assert.match((await run.start({ profileVersion: 'expired' })).error, /approve/);
  assert.match((await run.start({ travellers: [0, 0] })).error, /Select two to four/);
  assert.equal((await run.status()).phase, 'draft');
});

test('pauses for verification and resumes the same session', async () => {
  const run = setup();
  await run.open();
  await run.start();
  const tabId = run.quoteTab().id;
  await run.pause();
  assert.equal((await run.status()).reason, 'OTP');
  assert.equal((await run.job()).job.group.paused, true);
  await run.resume();
  assert.equal((await run.status()).phase, 'running');
  assert.equal(run.quoteTab().id, tabId);
});

test('a quote with mismatched flight, count, date, fare, route or currency keeps the run incomplete', async () => {
  for (const fields of [{ flight: 'other' }, { count: 2 }, { date: '2027-01-06' }, { fare: 'Flexi' }, { itinerary: '6E2150/6E6360' }, { currency: 'USD' }]) {
    const run = setup();
    await run.open();
    await run.start();
    await run.complete(2, 20000);
    await run.complete(1, 9800, fields);
    const state = await run.status();
    assert.equal(state.phase, 'incomplete', JSON.stringify(fields));
    assert.equal(state.results.length, 1);
    assert.equal(run.quoteTab(), undefined);
  }
});

test('an extra tab invalidates the session, even if it closes before the quote', async () => {
  const run = setup();
  await run.open();
  await run.start();
  const extra = await run.addQuoteTab();
  await run.removeTab(extra.id);
  const state = await run.status();
  assert.equal(state.phase, 'incomplete');
  assert.match(state.reason, /shared this quote session/);
  assert.equal(run.quoteTab(), undefined);
});

test('revoking saved profile consent stops the comparison and closes the quote tab', async () => {
  const run = setup();
  await run.open();
  await run.start();
  run.revoke();
  assert.match((await run.status()).reason, /Traveller profiles changed/);
  assert.equal(run.quoteTab(), undefined);
});
