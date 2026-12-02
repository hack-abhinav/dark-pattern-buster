/* One Yatra group comparison at a time, with a fresh Incognito session for each quote. */
'use strict';

self.dpbGroupQuotes = (() => {
  const KEY = 'lookahead:group-quotes';
  const PROFILE = 'dpb:traveller';
  const PAGE = chrome.runtime.getURL('group-quote.html');
  const TIMEOUT = 120000;
  const HOSTS = new Set(['flight.yatra.com', 'secure.yatra.com']);
  const error = (message) => ({ error: message });
  let queue = Promise.resolve();

  function serial(fn) {
    const next = queue.then(fn);
    queue = next.catch(() => {});
    return next;
  }

  async function load() {
    return (await chrome.storage.session.get(KEY))[KEY] || null;
  }

  const save = (run) => chrome.storage.session.set({ [KEY]: run });

  function yatraUrl(raw) {
    try {
      const url = new URL(raw);
      return url.protocol === 'https:' && !url.username && !url.password && !url.port && HOSTS.has(url.hostname)
        ? url : null;
    } catch (_) {
      return null;
    }
  }

  function searchForParty(searchUrl, count) {
    const url = new URL(searchUrl);
    // Yatra's own search URLs say ADT=2; match any spelling of the adult count, whatever its case.
    const keys = [...new Set(url.searchParams.keys())]
      .filter((key) => /^(?:adults?|adt|adultcount|noofadults)$/i.test(key) && /^\d+$/.test(url.searchParams.get(key) || ''));
    // Reuse only a count parameter that Yatra provided in this search URL.
    // The adapter still requires the site's visible passenger count before booking.
    if (keys.length === 1) url.searchParams.set(keys[0], String(count));
    return url.href;
  }

  // A brand-new visitor who jumps straight to a results link gets Yatra's "could not find the resource" page
  // (its own advice: "try us from Yatra.com Home Page again"). Each quote session is brand new, so it opens
  // the home page first, the way a person arrives, and searches from there.
  const HOME = 'https://www.yatra.com/';
  function loaded(tabId, timeout) {
    return new Promise((resolve) => {
      const done = (ok) => {
        clearTimeout(timer);
        chrome.tabs.onUpdated.removeListener(listen);
        resolve(ok);
      };
      const listen = (id, info) => {
        if (id === tabId && info.status === 'complete') done(true);
      };
      const timer = setTimeout(() => done(false), timeout);
      chrome.tabs.onUpdated.addListener(listen);
    });
  }

  async function visitHome(tabId) {
    const home = loaded(tabId, 20000);
    await chrome.tabs.update(tabId, { url: HOME });
    await home; // a slow home page is not fatal: the search below still runs, and its own checks apply
  }

  const incognitoWindows = async () => (await chrome.windows.getAll()).filter((w) => w.incognito);

  async function closeOwnTab(run) {
    const tabId = run.job?.tabId;
    if (Number.isInteger(tabId)) await chrome.tabs.remove(tabId).catch(() => {});
    run.job = null;
  }

  async function launchNext(run) {
    if (run.results.length === run.travellers.length + 1) {
      run.phase = 'done';
      run.reason = '';
      // Completed results need no profile references or search URL.
      delete run.travellers;
      delete run.profileVersion;
      delete run.searchUrl;
      return save(run);
    }
    if ((await incognitoWindows()).length) {
      run.phase = 'between';
      run.reason = 'Close your other Incognito windows before starting the next fresh quote.';
      return save(run);
    }

    const number = run.results.length;
    const indices = number === 0 ? run.travellers : [run.travellers[number - 1]];
    // Claim the tab before it loads Yatra, so its first content script sees the job.
    const win = await chrome.windows.create({ url: 'about:blank', incognito: true, focused: false, type: 'normal' });
    const tab = win.tabs?.[0] || (await chrome.tabs.query({ windowId: win.id }))[0];
    if (!tab || !tab.incognito) {
      if (tab) await chrome.tabs.remove(tab.id).catch(() => {});
      throw new Error('Chrome did not open an Incognito quote tab.');
    }
    run.job = { tabId: tab.id, windowId: win.id, indices, memo: {}, step: 'Search', expiresAt: Date.now() + TIMEOUT };
    if ((await incognitoWindows()).some((w) => w.id !== win.id)) {
      await closeOwnTab(run);
      run.phase = 'between';
      run.reason = 'An additional Incognito window opened. Close it before starting the next fresh quote.';
      return save(run);
    }
    run.phase = 'running';
    run.reason = '';
    run.job.step = 'Opening Yatra';
    await save(run);
    await visitHome(tab.id);
    if (!(await chrome.tabs.get(tab.id).catch(() => null))) return; // closed meanwhile: onRemoved ends the run
    await chrome.tabs.update(tab.id, { url: searchForParty(run.searchUrl, indices.length) });
  }

  async function fail(run, reason) {
    await closeOwnTab(run);
    run.phase = 'incomplete';
    run.reason = reason;
    delete run.travellers;
    delete run.profileVersion;
    delete run.searchUrl;
    await save(run);
  }

  async function launch(run) {
    try {
      await launchNext(run);
    } catch (_) {
      await fail(run, 'Chrome could not start the next quote session.');
    }
  }

  async function open(msg, sender) {
    const url = yatraUrl(sender.url);
    if (!sender.tab || sender.tab.incognito || sender.frameId !== 0 || url?.hostname !== 'flight.yatra.com') {
      return error('Open this from a flight card in a regular Yatra results tab.');
    }
    const f = msg.flight;
    const rawNo = String(f?.flightNo || '');
    const no = rawNo.replace(/[\s-]/g, '').toUpperCase();
    const dep = String(f?.departTime || '');
    const groupKey = typeof f?.groupKey === 'string' ? f.groupKey : '';
    if (!/^[A-Z0-9]{2}\d{1,4}$/.test(no) || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(dep) ||
        f?.id !== rawNo + '@' + dep || !groupKey.startsWith(f.id + '|') || groupKey.length > 64) {
      return error('The flight number and departure could not be identified.');
    }
    const current = await load();
    if (current && ['running', 'needs_user', 'between'].includes(current.phase)) {
      const tab = await chrome.tabs.get(current.coordinator).catch(() => null);
      if (tab) {
        await chrome.tabs.update(tab.id, { active: true });
        await chrome.windows.update(tab.windowId, { focused: true });
        return { ok: true };
      }
      await fail(current, 'The comparison panel was closed.');
    }
    const tab = await chrome.tabs.create({ url: 'about:blank', windowId: sender.tab.windowId });
    const date = /^\d{4}-\d{2}-\d{2}$/.test(msg.date || '') ? msg.date : '';
    await save({
      coordinator: tab.id, phase: 'draft', searchUrl: url.href,
      flight: { id: f.id, flightNo: rawNo, departTime: dep, groupKey },
      date, results: [], count: 0
    });
    await chrome.tabs.update(tab.id, { url: PAGE });
    return { ok: true };
  }

  async function begin(run, msg) {
    if (run.phase !== 'draft') return error('This comparison has already started.');
    if (!(await chrome.extension.isAllowedIncognitoAccess())) {
      return error('In chrome://extensions, open Dark Pattern Buster Details and enable Allow in Incognito.');
    }
    if ((await incognitoWindows()).length) return error('Close all Incognito windows, then start the comparison again.');
    const profile = (await chrome.storage.local.get(PROFILE))[PROFILE];
    const indices = msg.travellers;
    if (!profile?.consentAt || !profile.email || !profile.phone || !Array.isArray(indices) ||
        !Array.isArray(profile.travellers) || indices.length < 2 || indices.length > 4 ||
        new Set(indices).size !== indices.length ||
        indices.some((i) => !Number.isInteger(i) || i < 0 || i >= 4 || !profile.travellers[i]?.firstName)) {
      return error('Select two to four saved travellers with contact details.');
    }
    const date = String(msg.date || '');
    const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T00:00:00Z') : null;
    if (!day || !Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== date || (run.date && run.date !== date)) {
      return error('Use the departure date for the selected flight.');
    }
    if (msg.approved !== true || msg.profileVersion !== profile.consentAt) {
      return error('Review the selected traveller profiles and approve this comparison.');
    }
    Object.assign(run, { date, count: indices.length, travellers: indices, profileVersion: profile.consentAt });
    await launch(run);
    return { ok: true };
  }

  function quoteTab(run, sender) {
    return !!(run?.job && sender.tab?.incognito && sender.frameId === 0 &&
      sender.tab.id === run.job.tabId && sender.tab.windowId === run.job.windowId && yatraUrl(sender.url));
  }

  async function finish(run, msg) {
    if (run.phase !== 'running') return { ok: false };
    if (msg.status === 'needs_user') {
      run.phase = 'needs_user';
      run.reason = String(msg.reason || 'Yatra needs your help in the quote tab.').slice(0, 220);
      await save(run);
      await chrome.windows.update(run.job.windowId, { focused: true }).catch(() => {});
      return { ok: true };
    }
    const q = msg.quote;
    const window = await chrome.windows.get(run.job.windowId, { populate: true }).catch(() => null);
    const isolated = window?.tabs?.length === 1 && (await incognitoWindows()).every((w) => w.id === run.job.windowId);
    if (msg.status !== 'ok' || !isolated || q?.currency !== 'INR' || q.count !== run.job.indices.length ||
        q.flight !== run.flight.id || q.date !== run.date || typeof q.fare !== 'string' || !q.fare || q.fare.length > 80 ||
        typeof q.itinerary !== 'string' || !q.itinerary || q.itinerary.length > 150 ||
        (run.results.length && (run.results[0].fare !== q.fare || run.results[0].itinerary !== q.itinerary)) ||
        !Number.isFinite(msg.total) || msg.total <= 0) {
      const reason = !isolated ? 'Another Incognito tab shared this quote session.'
        : msg.status === 'ok' ? 'Yatra returned a quote with incomplete or unmatched flight, fare or passenger details.'
        : String(msg.reason || 'Yatra did not show a comparable You Pay quote.').slice(0, 220);
      await fail(run, reason);
      return { ok: true };
    }
    run.results.push({ total: msg.total, at: Date.now(), fare: q.fare, itinerary: q.itinerary, count: q.count });
    await closeOwnTab(run);
    await launch(run);
    return { ok: true };
  }

  async function resume(run) {
    if (run.phase === 'between') {
      await launch(run);
      return { ok: true };
    }
    if (run.phase !== 'needs_user') return { ok: false };
    const url = yatraUrl((await chrome.tabs.get(run.job.tabId).catch(() => null))?.url);
    if (!url) return error('Return the quote tab to the Yatra checkout or cancel the comparison.');
    run.phase = 'running';
    run.job.expiresAt = Date.now() + TIMEOUT;
    run.reason = '';
    await save(run);
    const reply = await chrome.tabs.sendMessage(run.job.tabId, { type: 'group:resume-worker' }).catch(() => null);
    if (!reply?.ok) {
      run.phase = 'needs_user';
      run.reason = 'Wait for the Yatra page to finish loading, then resume the quote.';
      await save(run);
    }
    return { ok: true };
  }

  // Only the comparison panel and the owned quote tab may control the queue.
  function handle(msg, sender) {
    return serial(async () => {
      if (msg.type === 'group:open') return open(msg, sender);
      const run = await load();
      const panel = run && sender.url === PAGE && sender.tab?.id === run.coordinator;
      const owned = quoteTab(run, sender);
      if (!panel && !owned) return null;
      if (run.phase === 'running' && run.job.expiresAt <= Date.now()) {
        await fail(run, 'The Yatra payment quote timed out.');
      }
      if (panel) {
        if (msg.type === 'group:status') return {
          phase: run.phase, flight: run.flight, date: run.date, count: run.count,
          current: run.job?.step || '', reason: run.reason || '', results: run.results
        };
        if (msg.type === 'group:start') return begin(run, msg);
        if (msg.type === 'group:resume') return resume(run);
        if (msg.type === 'group:focus' && run.phase === 'needs_user') {
          await chrome.tabs.update(run.job.tabId, { active: true });
          await chrome.windows.update(run.job.windowId, { focused: true });
          return { ok: true };
        }
        if (msg.type === 'group:cancel' && ['running', 'needs_user', 'between'].includes(run.phase)) {
          await fail(run, 'Comparison cancelled.');
          return { ok: true };
        }
      }
      if (!run.job || !owned) return null;
      if (msg.type === 'lookahead:job') {
        const job = run.job;
        return { job: {
          flight: run.flight, site: 'Yatra', memo: job.memo, reachedStep: job.step,
          group: {
            indices: job.indices, date: run.date, fare: run.results[0]?.fare || '',
            itinerary: run.results[0]?.itinerary || '', profileVersion: run.profileVersion,
            paused: run.phase === 'needs_user'
          }
        } };
      }
      if (msg.type === 'lookahead:alive') return { ok: run.phase === 'running' };
      if (run.phase !== 'running') return { ok: false };
      if (msg.type === 'lookahead:progress') {
        run.job.step = String(msg.step || '').slice(0, 40);
        run.job.memo = msg.memo;
        await save(run);
        return { ok: true };
      }
      if (msg.type === 'lookahead:same-tab') return { ok: true };
      if (msg.type === 'lookahead:done') {
        if (msg.status === 'ok' && yatraUrl(sender.url).hostname !== 'secure.yatra.com') {
          await fail(run, 'Yatra did not reach its payment gateway.');
          return { ok: true };
        }
        return finish(run, msg);
      }
      return null;
    });
  }

  chrome.tabs.onRemoved.addListener((id) => {
    serial(async () => {
      const run = await load();
      if (!run || !['running', 'needs_user', 'between'].includes(run.phase)) return;
      if (id === run.job?.tabId) await fail(run, 'The Yatra quote tab was closed.');
      else if (id === run.coordinator) await fail(run, 'The comparison panel was closed.');
    }).catch(() => {});
  });

  function checkIsolation(windowId, tabId) {
    serial(async () => {
      const run = await load();
      if (!run?.job || !['running', 'needs_user'].includes(run.phase)) return;
      if (windowId !== run.job.windowId || (tabId != null && tabId !== run.job.tabId)) {
        await fail(run, 'Another Incognito tab shared this quote session.');
      }
    }).catch(() => {});
  }

  chrome.windows.onCreated.addListener((win) => {
    if (win.incognito) checkIsolation(win.id);
  });
  chrome.tabs.onCreated.addListener((tab) => {
    if (tab.incognito) checkIsolation(tab.windowId, tab.id);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[PROFILE]) return;
    serial(async () => {
      const run = await load();
      if (run && ['running', 'needs_user', 'between'].includes(run.phase) &&
          changes[PROFILE].newValue?.consentAt !== run.profileVersion) {
        await fail(run, 'Traveller profiles changed. Start a new comparison.');
      }
    }).catch(() => {});
  });

  return { handle };
})();
