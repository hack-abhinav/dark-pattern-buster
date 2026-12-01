// The fare tab owns the quote. A checkout tab opened by Yatra can continue it.
'use strict';

const yatraKey = (tabId) => 'yatra:tab:' + tabId;
const sessionStore = chrome.storage.session;
let yatraQueue = Promise.resolve();

function serializeYatra(work) {
  const result = yatraQueue.then(work);
  yatraQueue = result.catch(() => {});
  return result;
}

async function findYatraRun(tabId) {
  const entry = (await sessionStore.get(yatraKey(tabId)))[yatraKey(tabId)];
  if (entry?.rootId !== undefined) {
    return (await sessionStore.get(yatraKey(entry.rootId)))[yatraKey(entry.rootId)];
  }
  return entry;
}

async function forgetYatra(run, fromTab) {
  await sessionStore.remove(run.tabs.map(yatraKey));
  for (const id of run.tabs.filter((id) => id !== fromTab)) {
    chrome.tabs.sendMessage(id, { type: 'yatra:ended', id: run.id }).catch(() => {});
  }
}

function publicRun(run) {
  const { profile, ...publicFields } = run;
  return publicFields;
}

async function processYatra(msg, sender) {
  const tabId = sender.tab?.id;
  if (tabId == null || sender.frameId !== 0) return {};
  const url = new URL(sender.url);
  if (url.protocol !== 'https:' || !/(^|\.)yatra\.com$/.test(url.hostname)) return {};
  const checkout = url.hostname === 'secure.yatra.com' && /^\/checkout-ui\/dom2\/price\/?$/.test(url.pathname);
  let run = await findYatraRun(tabId);
  if (run && Date.now() > run.expires) {
    await forgetYatra(run, tabId);
    run = null;
  }
  if (msg.op === 'start') {
    if (run && !run.result) return { error: 'A look-ahead is already running for this tab.' };
    if (run) await forgetYatra(run, tabId);
    const { flight, departure, atCheckout, suggestedSeats, profile } = msg;
    run = {
      id: crypto.randomUUID(), root: tabId, owner: tabId, tabs: [tabId], flight, departure,
      phase: atCheckout ? 'trip' : 'fare', suggestedSeats, profile,
      actions: [], summary: {}, expires: Date.now() + 15 * 60 * 1000
    };
  } else if (!run && msg.op === 'read' && sender.tab.openerTabId != null) {
    const parent = await findYatraRun(sender.tab.openerTabId);
    if (!parent || parent.owner !== sender.tab.openerTabId || parent.expires <= Date.now()) return {};
    if (!(checkout && parent.phase === 'trip') && parent.phase !== 'gateway') return {};
    if ((parent.phase === 'gateway' && !msg.gateway) ||
        msg.flight !== parent.flight || msg.departure !== parent.departure) return { waiting: true };
    run = parent;
    run.owner = tabId;
    run.tabs.push(tabId);
  } else if (!run) {
    return {};
  } else if (msg.op === 'read') {
    return { run: publicRun(run), here: run.owner === tabId };
  } else {
    if (msg.id !== run.id) return {};
    if (msg.op === 'cancel') {
      await forgetYatra(run, tabId);
      return { ok: true };
    }
    if (run.owner !== tabId || run.result) return {};
    if (msg.op === 'profile') {
      if (!checkout || run.phase !== 'checkout' ||
          url.searchParams.get('flightIdCSV') !== run.checkoutKey) return {};
      return { profile: run.profile };
    }
    if (msg.op === 'advance') {
      if (run.actions.includes(msg.action)) return { run: publicRun(run) };
      run.actions.push(msg.action);
      if (msg.phase) run.phase = msg.phase;
      if (msg.checkoutKey) run.checkoutKey = msg.checkoutKey;
      if (msg.summary) run.summary = msg.summary;
      if (msg.action === 'traveller-filled' || run.phase === 'gateway') delete run.profile;
    } else if (msg.op === 'finish' && run.phase === 'gateway') {
      run.result = msg.result;
      delete run.profile;
    } else {
      return {};
    }
  }
  const updates = { [yatraKey(run.root)]: run };
  if (run.owner !== run.root) updates[yatraKey(run.owner)] = { rootId: run.root };
  await sessionStore.set(updates);
  if (run.result) {
    for (const id of run.tabs.filter((id) => id !== tabId)) {
      chrome.tabs.sendMessage(id, { type: 'yatra:result', run: publicRun(run) }).catch(() => {});
    }
  }
  return { run: publicRun(run), ok: true, here: run.owner === tabId };
}

function yatraSession(msg, sender) {
  return serializeYatra(() => processYatra(msg, sender));
}

chrome.tabs.onRemoved.addListener((tabId) => {
  serializeYatra(async () => {
    const run = await findYatraRun(tabId);
    if (run?.result && run.owner === tabId && run.root !== tabId) {
      run.owner = run.root;
      run.tabs = run.tabs.filter((id) => id !== tabId);
      await sessionStore.set({ [yatraKey(run.root)]: run });
      await sessionStore.remove(yatraKey(tabId));
    } else if (run && (run.owner === tabId || run.root === tabId)) {
      await forgetYatra(run, tabId);
    } else {
      await sessionStore.remove(yatraKey(tabId));
    }
  });
});
