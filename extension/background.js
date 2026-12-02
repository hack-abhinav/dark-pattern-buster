/*
 * Background service worker.
 *
 * - Keeps the Price Ledger for the browser session (chrome.storage.session) and site memory
 *   (chrome.storage.local).
 * - Talks to the backend, so the website never sees those requests and no secret lives in the page.
 * - Takes the evidence screenshot when the user asks for one.
 */
'use strict';

importScripts('yatra/session.js', 'lookahead/group-quotes.js');

const DEFAULT_BACKEND = 'http://localhost:8000';

async function backendUrl() {
  const { settings } = await chrome.storage.local.get('settings');
  return (settings && settings.backendUrl) || DEFAULT_BACKEND;
}

async function callBackend(msg) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), msg.timeout || 6000);
  try {
    const base = (await backendUrl()).replace(/\/$/, '');
    const res = await fetch(base + msg.path, {
      method: msg.method || 'POST',
      headers: msg.body ? { 'content-type': 'application/json' } : {},
      body: msg.body ? JSON.stringify(msg.body) : undefined,
      signal: ctrl.signal
    });
    if (!res.ok) return { error: 'HTTP ' + res.status };
    if (msg.audio) {
      const buf = new Uint8Array(await res.arrayBuffer());
      let bin = '';
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      return { audio: btoa(bin), type: res.headers.get('content-type') || 'audio/mpeg' };
    }
    return { data: await res.json() };
  } catch (e) {
    return { error: e && e.name === 'AbortError' ? 'timeout' : String((e && e.message) || e) };
  } finally {
    clearTimeout(timer);
  }
}

async function handle(msg, sender) {
  if (msg && msg.type === 'yatra:session') return yatraSession(msg, sender);
  let group = null;
  if (msg?.type?.startsWith('group:') || (sender.tab?.incognito && msg?.type?.startsWith('lookahead:'))) {
    group = await self.dpbGroupQuotes.handle(msg, sender);
    if (group && msg.type !== 'lookahead:same-tab') return group;
  }
  switch (msg && msg.type) {
    case 'store:get': {
      const area = msg.area === 'session' ? chrome.storage.session : chrome.storage.local;
      const got = await area.get(msg.key);
      return { value: got[msg.key] };
    }
    case 'store:set': {
      const area = msg.area === 'session' ? chrome.storage.session : chrome.storage.local;
      await area.set({ [msg.key]: msg.value });
      return { ok: true };
    }
    case 'price:get':
    case 'price:set': {
      if (!sender.tab || sender.frameId !== 0) return {};
      const key = 'price-check:' + sender.tab.id;
      if (msg.type === 'price:get') return { quote: (await chrome.storage.session.get(key))[key] };
      await chrome.storage.session.set({ [key]: msg.quote });
      return { ok: true };
    }
    case 'backend':
      return callBackend(msg);
    case 'open:profile':
      await chrome.tabs.create({ url: chrome.runtime.getURL('profile.html') });
      return { ok: true };
    case 'lookahead:start':
      return startLookahead(msg, sender);
    case 'lookahead:job': {
      const job = sender.tab && lookahead.jobs.get(sender.tab.id);
      return { job: job ? { flight: job.flight, site: job.site, memo: job.memo, reachedStep: job.reachedStep } : null };
    }
    case 'lookahead:progress': {
      const job = sender.tab && lookahead.jobs.get(sender.tab.id);
      if (job) {
        job.reachedStep = String(msg.step || job.reachedStep).slice(0, 40);
        if (msg.memo && typeof msg.memo === 'object') job.memo = msg.memo;
      }
      return { ok: !!job };
    }
    case 'tab:incognito':
      return { incognito: !!(sender.tab && sender.tab.incognito) };
    case 'lookahead:alive':
      return { ok: !!(sender.tab && lookahead.jobs.has(sender.tab.id)) };
    case 'lookahead:same-tab': {
      if (!sender.tab || (!group?.ok && !lookahead.jobs.has(sender.tab.id))) return { error: 'not a look-ahead tab' };
      // In the page's own world: window.open(url) loads url in this tab instead of a new one.
      await chrome.scripting.executeScript({
        target: { tabId: sender.tab.id },
        world: 'MAIN',
        func: () => {
          window.open = function (url) {
            if (url) location.assign(String(url));
            return null;
          };
        }
      });
      return { ok: true };
    }
    case 'lookahead:continue':
      return continueToCheckout(msg, sender);
    case 'twin:fresh-window':
      return openAsNewVisitor(msg, sender);
    case 'lookahead:done': {
      const job = sender.tab && lookahead.jobs.get(sender.tab.id);
      if (job) job.finish(msg);
      return { ok: !!job };
    }
    case 'capture': {
      // Needs activeTab: works once the user has clicked the extension icon on this tab.
      try {
        const dataUrl = await chrome.tabs.captureVisibleTab(sender.tab.windowId, { format: 'png' });
        return { dataUrl };
      } catch (e) {
        return { error: String((e && e.message) || e) };
      }
    }
    default:
      return { error: 'unknown message' };
  }
}

// ---------------------------------------------------------------------------
// Look-ahead: walk the flight the user tapped to the page before payment
// ---------------------------------------------------------------------------
//
// The flight gets its own inactive tab that loads the search and runs the site's adapter
// (lookahead/core.js). If it reaches the payment page the tab is kept for "Continue"; otherwise it
// is closed. Only one tab works at a time: a newer request cancels the one in progress. If the site
// shows a CAPTCHA, OTP, login wall or "unusual activity" page, that tab is brought to the front for
// the user. Results go back to the tab that asked; price lines (never
// passenger details) go to the backend.

const LOOKAHEAD_MAX = 1; // only the flight the user tapped
const LOOKAHEAD_TIMEOUT = 90000;
const LOOKAHEAD_GAP = 1500; // pause between flights, to go easy on the site
const lookahead = { run: null, jobs: new Map() }; // jobs: look-ahead tabId → job

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const samePage = (a, b) => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    return x.origin === y.origin && x.pathname === y.pathname;
  } catch (e) {
    return false;
  }
};

async function startLookahead(msg, sender) {
  if (!sender.tab || !/^https?:/.test(msg.searchUrl || '')) return { error: 'bad request' };
  if (lookahead.run) cancelLookahead(lookahead.run, 'a newer look-ahead started.');
  const run = {
    requesterTabId: sender.tab.id,
    windowId: sender.tab.windowId,
    index: sender.tab.index,
    searchUrl: msg.searchUrl,
    cancelled: false,
    cancel: null
  };
  lookahead.run = run;
  const flights = (msg.flights || []).slice(0, LOOKAHEAD_MAX);
  runLookahead(run, msg, flights).finally(() => {
    if (lookahead.run === run) lookahead.run = null;
  });
  return { ok: true, flights: flights.length };
}

function cancelLookahead(run, reason) {
  run.cancelled = true;
  run.reason = reason;
  if (run.cancel) run.cancel(reason);
}

async function runLookahead(run, msg, flights) {
  const results = [];
  for (let i = 0; i < flights.length; i++) {
    const flight = flights[i];
    let result;
    if (run.cancelled) result = { status: 'failed', reason: 'Not tried: ' + (run.reason || 'look-ahead cancelled.'), reachedStep: '', total: null, lines: [] };
    else result = await lookOne(run, msg, flight);
    results.push({ flightId: flight.id, status: result.status, total: result.total, reachedStep: result.reachedStep, reason: result.reason });
    await tell(run, Object.assign({ type: 'lookahead:result', searchUrl: run.searchUrl, flightId: flight.id }, result));
    if (result.status === 'ok' && typeof result.total === 'number') {
      // Anonymised (the backend rejects a null total with 422): the site, the advertised fare and the price lines. No passenger details.
      callBackend({
        path: '/lookahead-result',
        body: { site: msg.site, advertised: flight.advertised, total: result.total, lines: result.lines }
      }).catch(() => {});
    }
    if (result.status === 'needs_user') {
      // The site wants a person: don't keep knocking.
      run.cancelled = true;
      run.reason = 'the site asked for you in the open tab.';
    }
    if (i < flights.length - 1 && !run.cancelled) await sleep(LOOKAHEAD_GAP);
  }
  // For debugging and the popup: the last run's outcome, without any personal data.
  await chrome.storage.session.set({ 'lookahead:last': { at: Date.now(), site: msg.site, results } });
}

function tell(run, message) {
  return chrome.tabs.sendMessage(run.requesterTabId, message).catch(() => {});
}

function cleanResult(r) {
  const num = (n) => (typeof n === 'number' && isFinite(n) ? n : null);
  const status = ['ok', 'needs_user', 'failed'].includes(r.status) ? r.status : 'failed';
  const lines = (list) => (Array.isArray(list) ? list : []).slice(0, 30).map((l) => ({
    label: String(l.label || '').slice(0, 60),
    amount: num(l.amount),
    preselected: !!l.preselected
  }));
  // Prices at an earlier step (Yatra: the passenger form), so a twin that stops there can be compared.
  const cp = r.checkpoint && typeof r.checkpoint === 'object' && num(r.checkpoint.total) ? {
    step: String(r.checkpoint.step || '').slice(0, 40),
    total: num(r.checkpoint.total),
    lines: lines(r.checkpoint.lines)
  } : null;
  return {
    status,
    total: num(r.total),
    lines: lines(r.lines),
    reachedStep: String(r.reachedStep || '').slice(0, 40),
    reason: String(r.reason || '').slice(0, 200),
    checkpoint: cp
  };
}

function lookOne(run, msg, flight) {
  return new Promise((resolve) => {
    const job = { flight, site: msg.site, memo: {}, reachedStep: 'Search', finish: null };
    let tabId = null;
    let settled = false;
    let timer = null;

    const finish = async (raw) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      run.cancel = null;
      if (tabId != null) lookahead.jobs.delete(tabId);
      const result = cleanResult(Object.assign({ reachedStep: job.reachedStep }, raw));
      if (tabId != null) {
        if (run.twin) {
          // A twin's throwaway browser: nobody to hand the tab to, and it must never come to the front.
          await chrome.tabs.remove(tabId).catch(() => {});
        } else if (result.status === 'needs_user') {
          // Hand the tab to the user, exactly as the site left it, with the agent's panel.
          await chrome.tabs.update(tabId, { active: true }).catch(() => {});
          await chrome.windows.update(run.windowId, { focused: true }).catch(() => {});
          chrome.tabs.sendMessage(tabId, { type: 'lookahead:handover' }).catch(() => {});
        } else if (result.status === 'ok') {
          // Keep the payment page (details filled in) for the results page's "Continue" button.
          await holdTab({ tabId, requesterTabId: run.requesterTabId, searchUrl: run.searchUrl, flightId: flight.id });
          result.held = true;
        } else {
          await chrome.tabs.remove(tabId).catch(() => {});
        }
      }
      resolve(result);
    };
    job.finish = finish;
    run.cancel = (reason) => finish({ status: 'failed', reason });

    chrome.tabs.create({ url: msg.searchUrl, active: false, windowId: run.windowId, index: run.index + 1 }).then((tab) => {
      tabId = tab.id;
      if (settled) {
        chrome.tabs.remove(tabId).catch(() => {});
        return;
      }
      lookahead.jobs.set(tabId, job);
      timer = setTimeout(() => finish({ status: 'failed', reason: 'Timed out after 90 s.' }), LOOKAHEAD_TIMEOUT);
    }, (e) => finish({ status: 'failed', reason: 'Could not open a tab: ' + String((e && e.message) || e) }));
  });
}

// ---------------------------------------------------------------------------
// Twin shopper: the same look-ahead, in a throwaway browser
// ---------------------------------------------------------------------------
//
// The backend's twin runner (backend/app/twins.py) starts a fresh Chrome with this extension and calls
// this over the DevTools protocol. It walks one flight to the payment page exactly like the user's own
// look-ahead and returns the total, so the two prices can be compared. Only reachable through DevTools
// on that throwaway browser: web pages and the message listener below can't call it.

self.dpbTwinRun = async function ({ site, searchUrl, flight }) {
  if (!/^https?:/.test(searchUrl || '') || !flight || !flight.id) return { status: 'failed', reason: 'bad twin request' };
  const [win] = await chrome.windows.getAll({ windowTypes: ['normal'] });
  const windowId = win ? win.id : (await chrome.windows.create({ url: 'about:blank', focused: false })).id;
  const run = { requesterTabId: -1, windowId, index: 0, searchUrl, cancelled: false, cancel: null, twin: true };
  return lookOne(run, { site, searchUrl }, flight);
};

// ---------------------------------------------------------------------------
// Payment pages kept for "Continue"
// ---------------------------------------------------------------------------
//
// After a successful check, its tab stays open on the payment page with the user's details filled in.
// "Continue" on the results page switches to it; the user goes on from there and pays themselves.
// Kept in chrome.storage.session, because Chrome stops an idle service worker. At most HELD_MAX per
// results page (oldest closed first); all close with the results page.

const HELD_KEY = 'lookahead:held';
const HELD_MAX = 3;
let heldQueue = Promise.resolve();

// Read-modify-write of the held list, one at a time. edit(list) returns the new list.
function editHeld(edit) {
  const result = heldQueue.then(async () => {
    const list = (await chrome.storage.session.get(HELD_KEY))[HELD_KEY] || [];
    const next = await edit(list.slice());
    await chrome.storage.session.set({ [HELD_KEY]: next });
    return next;
  });
  heldQueue = result.catch(() => {});
  return result;
}

function holdTab(entry) {
  return editHeld((list) => {
    const close = [];
    // A newer check of the same flight replaces the older tab.
    let next = list.filter((h) => {
      const same = h.requesterTabId === entry.requesterTabId && h.flightId === entry.flightId;
      if (same) close.push(h.tabId);
      return !same;
    });
    next.push(Object.assign({ at: Date.now() }, entry));
    const mine = next.filter((h) => h.requesterTabId === entry.requesterTabId);
    for (const h of mine.slice(0, Math.max(0, mine.length - HELD_MAX))) close.push(h.tabId);
    next = next.filter((h) => !close.includes(h.tabId));
    close.forEach((id) => chrome.tabs.remove(id).catch(() => {}));
    return next;
  });
}

async function continueToCheckout(msg, sender) {
  if (!sender.tab) return { error: 'bad request' };
  let found = null;
  await editHeld((list) => list.filter((h) => {
    if (h.requesterTabId === sender.tab.id && h.flightId === msg.flightId) {
      found = h;
      return false;
    }
    return true;
  }));
  const tab = found && (await chrome.tabs.get(found.tabId).catch(() => null));
  if (!tab) return { error: 'That checkout tab is closed.' };
  await chrome.tabs.update(tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});
  // Start the agent's panel there, so it can flag what the site pre-selected before the user pays.
  chrome.tabs.sendMessage(tab.id, { type: 'lookahead:handover' }).catch(() => {});
  return { ok: true };
}

// The twin shopper found that a brand-new visitor on a laptop pays less: open the same search in a
// private (incognito) window, which has none of this browser's cookies or history, so the site sees a
// new visitor and quotes the twin's price. Only the requesting page's own site is opened.
async function openAsNewVisitor(msg, sender) {
  let url;
  try {
    url = new URL(String(msg.url || ''));
    const from = new URL(sender.tab && sender.tab.url);
    if (!/^https?:$/.test(url.protocol) || url.origin !== from.origin) throw new Error('other site');
  } catch (e) {
    return { error: 'bad request' };
  }
  try {
    await chrome.windows.create({ url: url.href, incognito: true, focused: true });
  } catch (e) {
    // Private windows can be turned off (Chrome policy, some managed or child accounts).
    return { error: 'private windows are turned off in this Chrome' };
  }
  // Whether this extension runs in private windows too (off unless allowed in chrome://extensions).
  let extensionThere = false;
  try {
    extensionThere = !!(await chrome.extension.isAllowedIncognitoAccess());
  } catch (e) { /* unknown: say it may be off */ }
  return { ok: true, extensionThere };
}

chrome.tabs.onRemoved.addListener((tabId) => {
  editHeld((list) => list.filter((h) => {
    if (h.tabId === tabId) {
      // The user closed a kept payment page: the results page drops its "Continue" button.
      chrome.tabs.sendMessage(h.requesterTabId, { type: 'lookahead:released', searchUrl: h.searchUrl, flightId: h.flightId }).catch(() => {});
      return false;
    }
    if (h.requesterTabId === tabId) {
      chrome.tabs.remove(h.tabId).catch(() => {});
      return false;
    }
    return true;
  })).catch(() => {});
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove('price-check:' + tabId).catch(() => {});
  const job = lookahead.jobs.get(tabId);
  if (job) job.finish({ status: 'failed', reason: 'The look-ahead tab was closed.' });
  const run = lookahead.run;
  if (run && run.requesterTabId === tabId) cancelLookahead(run, 'the results page was closed.');
});

chrome.tabs.onUpdated.addListener((tabId, info) => {
  const run = lookahead.run;
  // The user left the results page (for example picked a flight): stop, so we never race their booking.
  if (run && run.requesterTabId === tabId && info.url && !samePage(info.url, run.searchUrl)) {
    cancelLookahead(run, 'you left the results page.');
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  handle(msg, sender).then(sendResponse, (e) => sendResponse({ error: String(e) }));
  return true; // answer asynchronously
});
