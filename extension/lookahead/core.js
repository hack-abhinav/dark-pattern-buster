/*
 * Look-ahead: the real price of each result, before you pick.
 *
 * On a results page each flight gets a "Real price" button. When the user taps one, the agent asks the
 * background worker to walk that flight, and only that flight, to the page just before payment. The background opens the search in a new inactive tab; in that tab this
 * file runs the matching site adapter instead of the normal agent. The adapter clicks through the
 * checkout the way a shopper who accepts every default would, fills the traveller form from the saved
 * profile, and stops on the payment page, where it reads the site's own price lines and total.
 *
 * Hard rules, enforced here for every adapter:
 *   - never fill card, UPI, bank, OTP or password fields;
 *   - never click Pay or anything that confirms a booking;
 *   - on a CAPTCHA, OTP, login wall or "unusual activity" page: stop("needs_user"), and the background
 *     brings that tab to the front for the user. Never try to solve or get around it;
 *   - passenger details never leave the tab: they are not logged, not stored, not sent.
 *
 * Adapter registry: DPB.lookahead.adapters[host] = {
 *   matches(url)    → true if this adapter handles that URL
 *   run(ctx)        → called on every page load of a look-ahead tab; drives this page, then either
 *                     navigates (and runs again on the next page) or calls ctx.stop(...)
 *   listFlights()   → optional, on the results page: [{ id, label, flightNo, departTime, advertised, el, priceEl }]
 *   origin()        → optional, on the results page: the departure airport's IATA code (for delay data)
 * }
 *
 * Also on the results page, through the backend (no tab opens for either):
 *   - delays: how late each listed flight usually is (backend/app/delays.py: demo, OpenSky, DGCA);
 *   - twin shopper: after a flight's real price is found, fresh browsers on the backend check what a
 *     brand-new visitor and a phone pay for the same flight (backend/app/twins.py). If they pay less,
 *     the site is pricing this user personally.
 */
(function () {
  'use strict';

  const DPB = (window.DPB = window.DPB || {});
  const U = DPB.util;
  const P = DPB.platform;
  const LA = (DPB.lookahead = DPB.lookahead || {});

  LA.adapters = LA.adapters || {};
  LA.MAX_CARDS = 40; // flights on one results page that get a "Real price" button
  const PROFILE_KEY = 'dpb:traveller';
  const CACHE_MINUTES = 10;

  LA.adapterFor = function (url) {
    let u;
    try {
      u = new URL(url || location.href);
    } catch (e) {
      return null;
    }
    const ok = (a) => {
      try {
        return !!(a && a.matches(u.href));
      } catch (e) {
        return false;
      }
    };
    if (ok(LA.adapters[u.host])) return LA.adapters[u.host];
    return Object.values(LA.adapters).find(ok) || null;
  };

  // ---------------------------------------------------------------------------
  // Pages a person has to handle: CAPTCHA, OTP, login wall, "unusual activity"
  // ---------------------------------------------------------------------------

  const BLOCK_TEXT_RE = /captcha|verify (that )?you('| a)re (a )?human|are you (a )?(robot|human)|i'?m not a robot|unusual (activity|traffic)|suspicious activity|automated (queries|requests|traffic)|access (is )?denied|request (was |has been )?blocked|you have been blocked|one[- ]time password|enter (the )?otp|otp (has been |was )?sent|verification code|(log|sign) ?in to continue|please (log|sign) ?in\b|session (has )?expired/i;
  const BLOCK_TITLE_RE = /captcha|access denied|attention required|unusual|blocked|are you a robot|security check/i;
  // Interstitials that clear by themselves (the site's own JavaScript runs a check, nothing to click).
  const PASSIVE_TITLE_RE = /challenge validation|just a moment|checking your browser|please wait/i;
  const CAPTCHA_SEL = 'iframe[src*="recaptcha"], iframe[src*="hcaptcha"], iframe[src*="challenges.cloudflare.com"], ' +
    'iframe[src*="captcha" i], iframe[title*="captcha" i], [class*="captcha" i], [id*="captcha" i], .g-recaptcha, .h-captcha, .cf-turnstile';
  const SECRET_INPUT_SEL = 'input[type="password"], input[autocomplete="one-time-code"], input[name*="otp" i], input[id*="otp" i], input[placeholder*="otp" i]';

  function visibleText(el) {
    return el ? String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : '';
  }

  LA.blocker = function () {
    const title = document.title || '';
    const shown = (sel) => Array.from(document.querySelectorAll(sel)).some((el) => U.visible(el) && !U.isOurs(el));
    if (shown(CAPTCHA_SEL)) return { reason: 'The site is showing a CAPTCHA.' };
    if (shown(SECRET_INPUT_SEL)) return { reason: 'The site is asking for a password or OTP.' };
    if (BLOCK_TITLE_RE.test(title)) return { reason: 'The site showed a "' + U.short(title, 50) + '" page.' };
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]'))
      .filter((d) => U.visible(d) && !U.isOurs(d));
    for (const d of dialogs) {
      if (BLOCK_TEXT_RE.test(visibleText(d).slice(0, 2000))) return { reason: 'The site opened a sign-in or verification dialog.' };
    }
    const body = visibleText(document.body);
    // Interstitial pages are short; long checkout pages mention "OTP" or "login" in fine print.
    if (body.length < 2500 && BLOCK_TEXT_RE.test(body)) return { reason: 'The site is asking to check that you are a person, or to sign in.' };
    if (PASSIVE_TITLE_RE.test(title)) return { passive: true, reason: 'The site is running a browser check ("' + U.short(title, 40) + '").' };
    return null;
  };

  // ---------------------------------------------------------------------------
  // Things the look-ahead must never touch
  // ---------------------------------------------------------------------------

  // Buttons that pay or confirm a booking. "Proceed to pay" / "Continue to payment" only open the payment
  // page and are allowed; "Pay ₹5,846", "Pay now", "Confirm booking" are not.
  const PAY_RE = /^\s*pay\b|\bpay\s*(now|securely|₹|rs\.?|inr|\d)|make (the )?payment|complete (your )?(booking|payment|purchase)|confirm (and |& )?(book|pay|purchase)|confirm (your )?(booking|order|payment)|place (your )?order|\bpurchase\b|authori[sz]e|buy now|book (and|&) pay/i;
  const PAY_FIELD_RE = /card|cc-|cvv|cvc|csc|expir|upi|vpa|\bifsc\b|account ?(no|number)|acc(oun)?t[-_ ]?num|net ?banking|routing|\botp\b|one-time|passw|\bpin\b|aadhaa?r|\bpan\b|passport/i;

  function controlText(el) {
    return String(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
  }

  function isPaymentField(el) {
    if (!el || el.nodeType !== 1) return true;
    const type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'password') return true;
    const attrs = [el.name, el.id, el.getAttribute('autocomplete'), el.getAttribute('placeholder'), el.getAttribute('aria-label'),
      el.labels && el.labels[0] ? el.labels[0].textContent : ''].join(' ');
    return PAY_FIELD_RE.test(attrs) || U.inPaymentArea(el);
  }

  LA.isPayButton = function (el) {
    return PAY_RE.test(controlText(el)) || U.inPaymentArea(el);
  };

  // ---------------------------------------------------------------------------
  // Finding things on the page
  // ---------------------------------------------------------------------------

  const CLICKABLE = 'button, a[href], [role="button"], [role="radio"], [role="tab"], [role="option"], input[type="submit"], input[type="button"], label';

  function firstVisible(list) {
    return Array.from(list).find((el) => U.visible(el) && !U.isOurs(el)) || null;
  }

  // target: a CSS selector, the visible text of a control, a RegExp for that text, or a function.
  LA.find = function (target, root) {
    const scope = root || document;
    if (typeof target === 'function') return target() || null;
    if (target instanceof RegExp) {
      return firstVisible(Array.from(scope.querySelectorAll(CLICKABLE)).filter((el) => target.test(controlText(el))));
    }
    const s = String(target);
    try {
      const el = firstVisible(scope.querySelectorAll(s));
      if (el) return el;
    } catch (e) { /* not a selector: look for it as text */ }
    const want = s.trim().toLowerCase();
    const exact = firstVisible(Array.from(scope.querySelectorAll(CLICKABLE)).filter((el) => controlText(el).toLowerCase() === want));
    if (exact) return exact;
    // Any visible element whose own text contains it (headings, step titles). Deepest match wins.
    const all = Array.from(scope.querySelectorAll('body *')).filter((el) => el.childElementCount <= 2 &&
      !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(el.tagName) && (el.textContent || '').toLowerCase().includes(want));
    return firstVisible(all.reverse());
  };

  // ---------------------------------------------------------------------------
  // The look-ahead tab: run the adapter
  // ---------------------------------------------------------------------------

  const STOPPED = new Error('look-ahead stopped');

  // The traveller profile the options page saves (sanvi/profile):
  //   { travellers: [{ firstName, lastName, gender, dob }], email, phone, consentAt }
  // gender is "female" | "male" | "other" | "prefer-not-to-say"; dob is YYYY-MM-DD.
  // Only used once the user has agreed (consentAt set). Otherwise null: the adapter decides what to do
  // without one (Yatra stops at the passenger form and asks the user).
  async function readProfiles(group) {
    try {
      const got = await chrome.storage.local.get(PROFILE_KEY);
      const p = got && got[PROFILE_KEY];
      if (!p || typeof p !== 'object') return null;
      if (typeof p.consentAt !== 'string' || !p.consentAt.trim()) return null;
      if (group && group.profileVersion !== p.consentAt) return null;
      if (!Array.isArray(p.travellers)) return null;
      const str = (v) => (v == null ? '' : String(v).trim());
      const chosen = (group ? group.indices : [0]).map((i) => p.travellers[i]);
      if (chosen.some((t) => !t || typeof t !== 'object')) return null;
      return chosen.map((t) => ({
        firstName: str(t.firstName),
        middleName: str(t.middleName),
        lastName: str(t.lastName),
        gender: str(t.gender).toLowerCase(),
        dob: str(t.dob),
        email: str(p.email),
        phone: str(p.phone).replace(/[^\d+]/g, ''),
        countryCode: str(p.countryCode) || '+91',
        nationality: str(p.nationality) || 'IN'
      }));
    } catch (e) {
      return null;
    }
  }

  // Whether a look-ahead would fill the user's saved details (so the button can say so).
  LA.hasProfile = async function () {
    return !!(await readProfiles());
  };

  function makeCtx(job) {
    let stopped = false;
    const guard = () => {
      if (stopped) throw STOPPED;
    };

    const ctx = {
      flight: job.flight,
      site: job.site,
      group: job.group,
      profiles: null,
      memo: job.memo || {}, // kept by the background across page loads of this tab (no personal data in here)
      profile: null,
      status: null, // how stop() ended this tab: "ok" | "needs_user" | "failed"
      get stopped() {
        return stopped;
      },

      // Wait for a selector, a control's text, a RegExp or a function to turn up. Returns the element or null.
      async waitFor(target, timeout) {
        const end = Date.now() + (timeout || 15000);
        let passiveSince = 0;
        for (;;) {
          guard();
          const b = LA.blocker();
          if (b && !b.passive) {
            await ctx.stop('needs_user', b.reason);
            throw STOPPED;
          }
          if (b && b.passive) {
            // The site's own check usually clears by itself. Wait; never interact with it.
            passiveSince = passiveSince || Date.now();
            if (Date.now() - passiveSince > 25000) {
              await ctx.stop('needs_user', b.reason + ' It did not clear by itself.');
              throw STOPPED;
            }
          } else {
            passiveSince = 0;
            const el = LA.find(target);
            if (el) return el;
            if (Date.now() > end) return null;
          }
          await U.sleep(250);
        }
      },

      // Click like a user. Refuses anything that pays or confirms a booking.
      async click(el) {
        guard();
        if (ctx.group && !(await P.send({ type: 'lookahead:alive' })).ok) throw STOPPED;
        if (!el || !el.isConnected) throw new Error('nothing to click');
        if (LA.isPayButton(el)) {
          await ctx.stop('failed', 'Stopped before a button that pays or confirms a booking.');
          throw STOPPED;
        }
        el.scrollIntoView({ block: 'center', inline: 'center' });
        const r = el.getBoundingClientRect();
        const at = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
        el.dispatchEvent(new PointerEvent('pointerover', at));
        el.dispatchEvent(new PointerEvent('pointerdown', at));
        el.dispatchEvent(new MouseEvent('mousedown', at));
        if (el.focus) el.focus({ preventScroll: true });
        el.dispatchEvent(new PointerEvent('pointerup', at));
        el.dispatchEvent(new MouseEvent('mouseup', at));
        el.click();
        await U.sleep(300);
        return true;
      },

      // Type a value like a user: input and change events, so React/Vue forms see it. Never payment fields.
      async fill(el, value) {
        guard();
        if (ctx.group && !(await P.send({ type: 'lookahead:alive' })).ok) throw STOPPED;
        if (!el || !el.isConnected) throw new Error('nothing to fill');
        if (isPaymentField(el)) {
          await ctx.stop('failed', 'Stopped before a payment field.');
          throw STOPPED;
        }
        el.scrollIntoView({ block: 'center' });
        if (el.focus) el.focus({ preventScroll: true });
        // A look-ahead tab is never focused, so focus() and blur() fire no focusin/focusout. React listens
        // for those (onFocus/onBlur), and some forms (MakeMyTrip) only keep a value on blur: send them.
        el.dispatchEvent(new FocusEvent('focus'));
        el.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
        const type = (el.getAttribute('type') || '').toLowerCase();
        if (el.tagName === 'SELECT') {
          const want = String(value).trim().toLowerCase();
          const opts = Array.from(el.options);
          const opt = opts.find((o) => o.value.toLowerCase() === want || o.text.trim().toLowerCase() === want) ||
            opts.find((o) => o.text.toLowerCase().includes(want));
          if (!opt) return false;
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, opt.value);
        } else if (type === 'checkbox' || type === 'radio') {
          if (!!value !== el.checked) el.click();
        } else {
          const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(value));
          el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: String(value) }));
        }
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new FocusEvent('blur'));
        el.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
        if (el.blur) el.blur();
        await U.sleep(120);
        return true;
      },

      // The site's own price summary on this page: { total, lines: [{ label, amount }] }.
      readPriceLines() {
        const snap = DPB.snapshot();
        if (!snap.summary) return { total: null, lines: [] };
        return {
          total: snap.summary.total.amount,
          lines: snap.summary.lines.filter((l) => l.label).map((l) => ({ label: U.short(l.label, 60), amount: l.amount }))
        };
      },

      // Record how far this flight got (shown in the result), and keep memo for the next page.
      async step(name) {
        guard();
        job.reachedStep = name;
        ctx.memo.lastStep = name;
        await P.send({ type: 'lookahead:progress', step: name, memo: ctx.memo });
      },

      // Some sites open checkout with window.open; keep it in this tab so the look-ahead can follow.
      async keepInThisTab() {
        guard();
        await P.send({ type: 'lookahead:same-tab' });
      },

      // status: "ok" | "needs_user" | "failed". extra: { total, lines: [{ label, amount, preselected }] }.
      async stop(status, reason, extra) {
        if (stopped) return;
        stopped = true;
        ctx.status = status;
        const e = extra || {};
        ctx.lines = e.lines || [];
        await P.send({
          type: 'lookahead:done',
          status,
          reason: reason || '',
          total: typeof e.total === 'number' ? e.total : null,
          lines: (e.lines || []).map((l) => ({ label: U.short(l.label, 60), amount: l.amount, preselected: !!l.preselected })),
          reachedStep: job.reachedStep || '',
          // Prices at an earlier step the adapter recorded (Yatra: the passenger form), for the twin shopper.
          checkpoint: ctx.memo.checkpoint || null,
          ...(ctx.group ? { quote: e.quote } : {})
        });
      }
    };
    return ctx;
  }

  // Is this tab one the background opened for a look-ahead? Resolves to the job or null.
  let jobPromise = null;
  LA.job = function () {
    if (!P || !P.isExtension) return Promise.resolve(null);
    if (!jobPromise) jobPromise = P.send({ type: 'lookahead:job' }).then((res) => (res && res.job) || null);
    return jobPromise;
  };

  // Runs the adapter in a look-ahead tab. Once the tab is handed to the user (they tapped "Continue", or the
  // site needs them) it resolves to what the agent there should know: the flight, and the price lines the
  // site pre-selected on the way (so they're flagged and can be removed). Resolves to null otherwise.
  LA.runWorker = async function (job) {
    if (job.group?.paused) return null;
    const ctx = makeCtx(job);
    const adapter = LA.adapterFor(location.href);
    // Listen from the start: the background may hand the tab over right after stop().
    const handedOver = job.group ? null : new Promise((resolve) => {
      chrome.runtime.onMessage.addListener((msg) => {
        if (msg && msg.type === 'lookahead:handover') resolve(true);
      });
    });
    const alive = setInterval(() => P.send({ type: 'lookahead:alive' }), 10000);
    try {
      if (!adapter) return await ctx.stop('failed', 'No look-ahead adapter for ' + location.host + '.');
      ctx.profiles = await readProfiles(job.group);
      ctx.profile = ctx.profiles?.[0] || null;
      if (job.group && !ctx.profiles) return await ctx.stop('failed', 'The approved traveller profiles changed. Start a new comparison.');
      await ctx.waitFor('body', 1000); // runs the CAPTCHA / login check once before the adapter starts
      await adapter.run(ctx);
      // If run() returned without stopping, a navigation is on its way; the next page runs the adapter again.
      // A page that never moves on hits the background's 90 s timeout.
    } catch (e) {
      if (e !== STOPPED) await ctx.stop('failed', 'Look-ahead error at ' + (job.reachedStep || 'start') + ': ' + U.short((e && e.message) || String(e), 120));
    } finally {
      clearInterval(alive);
    }
    if (job.group) return null;
    if (!ctx.stopped || (ctx.status !== 'ok' && ctx.status !== 'needs_user')) return null;
    await handedOver;
    return {
      flight: job.flight,
      preselected: (ctx.lines || []).filter((l) => l.preselected && l.amount > 0).map((l) => ({ label: l.label, amount: l.amount }))
    };
  };

  // ---------------------------------------------------------------------------
  // The results page: ask for a look-ahead and collect results
  // ---------------------------------------------------------------------------

  // status: idle → checking → ready ⇄ running (one flight at a time), or failed if the background won't start.
  // results: flightId → that flight's last result; current: the flight being checked now.
  LA.state = { status: 'idle', site: null, searchUrl: null, flights: [], results: {}, current: null, last: null, twins: {}, delays: {} };
  const TWIN_POLL_MS = 2000;
  const TWIN_GIVE_UP_MS = 4 * 60000;

  // Is this still the results page the look-ahead started on? Sites rewrite their own address after
  // loading (MakeMyTrip turns "15/12/2026" into "15%2F12%2F2026"), so compare the decoded addresses.
  const decoded = (url) => {
    try {
      return decodeURIComponent(String(url || ''));
    } catch (e) {
      return String(url || '');
    }
  };
  const onSearchPage = () => !!LA.state.searchUrl && decoded(location.href) === decoded(LA.state.searchUrl);

  function cacheKey(url) {
    return 'lookahead:' + U.hash(url);
  }

  function publicFlight(f) {
    return { id: f.id, label: f.label, flightNo: f.flightNo, departTime: f.departTime, advertised: f.advertised };
  }

  // Every flight on the page that a "Real price" button can go on (live elements included).
  function listFlights(adapter) {
    try {
      return adapter.listFlights().filter((f) => f && f.id && f.advertised > 0).slice(0, LA.MAX_CARDS);
    } catch (e) {
      return [];
    }
  }

  // The results page's flights as they are now, for the overlay's per-card buttons.
  LA.liveCards = function () {
    if (LA.state.status === 'idle' || !onSearchPage()) return [];
    const adapter = LA.adapterFor(location.href);
    return adapter ? listFlights(adapter) : [];
  };

  function saveCache() {
    const ok = {};
    for (const [id, r] of Object.entries(LA.state.results)) if (r.status === 'ok') ok[id] = r;
    const twins = {};
    for (const [id, t] of Object.entries(LA.state.twins)) if ((t.status === 'done' || t.status === 'failed') && ok[id]) twins[id] = t;
    return P.set('session', cacheKey(LA.state.searchUrl), { at: Date.now(), results: ok, twins });
  }

  // Called on every scan of a results page. Never opens a tab by itself: it gets the look-ahead "ready"
  // (with any prices checked in the last few minutes) and the overlay puts a "Real price" button on each
  // flight. Only the flight the user taps is checked. The profile page promises the user's details are
  // filled in only after that tap.
  let onUpdateFn = () => {};
  LA.maybeStart = async function (onUpdate) {
    if (!P || !P.isExtension) return;
    const adapter = LA.adapterFor(location.href);
    if (!adapter || typeof adapter.listFlights !== 'function') return;
    if (LA.state.status !== 'idle') {
      // Same results page: cards that scrolled into view (MakeMyTrip only builds the ones near the
      // screen) get their delay data too.
      if (onSearchPage()) return loadDelays(adapter, listFlights(adapter));
      // A new search in the same tab (the site changed the page without reloading): start over, unless
      // a check is under way.
      if (LA.state.status === 'running' || LA.state.status === 'checking') return;
      LA.state.status = 'idle';
    }
    const flights = listFlights(adapter);
    if (!flights.length) return;

    onUpdateFn = onUpdate;
    watchProfile();
    listen();
    const searchUrl = location.href;
    Object.assign(LA.state, { status: 'checking', site: location.host, searchUrl, flights: flights.map(publicFlight), results: {},
      current: null, last: null, needsProfile: !!adapter.usesProfile, usesProfile: false, twins: {}, delays: {} });
    delaysAsked.clear();

    const cached = await P.get('session', cacheKey(searchUrl));
    if (cached && cached.results && Date.now() - cached.at < CACHE_MINUTES * 60000) {
      LA.state.results = cached.results;
      LA.state.twins = cached.twins || {};
    }
    loadDelays(adapter, flights);
    // A price found before the twin shopper existed (or before a reload cut it short): compare it now.
    for (const [id, r] of Object.entries(LA.state.results)) {
      if (r.status === 'ok' && typeof r.total === 'number' && !LA.state.twins[id]) startTwins(id, r);
    }
    LA.state.usesProfile = await LA.hasProfile();
    LA.state.status = 'ready';
    onUpdate();
  };

  // Saving or clearing the Traveller Profile (in another tab) updates what the panel promises.
  let watchingProfile = false;
  function watchProfile() {
    if (watchingProfile) return;
    watchingProfile = true;
    chrome.storage.onChanged.addListener(async (changes, area) => {
      if (area !== 'local' || !changes[PROFILE_KEY] || LA.state.status === 'idle') return;
      LA.state.usesProfile = await LA.hasProfile();
      onUpdateFn();
    });
  }

  let listening = false;
  function listen() {
    if (listening) return;
    listening = true;
    chrome.runtime.onMessage.addListener((msg) => {
      if (msg && msg.type === 'lookahead:released' && msg.searchUrl === LA.state.searchUrl) {
        const r = LA.state.results[msg.flightId];
        if (r) r.held = false;
        saveCache();
        onUpdateFn();
        return;
      }
      if (!msg || msg.type !== 'lookahead:result' || msg.searchUrl !== LA.state.searchUrl) return;
      LA.state.results[msg.flightId] = msg;
      if (msg.status === 'ok' && typeof msg.total === 'number') startTwins(msg.flightId, msg);
      LA.state.last = msg;
      if (msg.flightId === LA.state.current) {
        LA.state.current = null;
        LA.state.status = 'ready';
      }
      saveCache();
      onUpdateFn();
    });
  }

  // "Try again" after the background refused to start.
  LA.retry = function () {
    if (LA.state.status !== 'failed') return;
    LA.state.status = 'ready';
    onUpdateFn();
  };

  // The user tapped "Continue" on a checked flight: switch to the payment page the look-ahead reached,
  // with their details already filled in. If that tab is gone, the flight can be checked again.
  LA.continue = async function (flightId) {
    const r = LA.state.results[flightId];
    if (!r || !r.held) return;
    const res = await P.send({ type: 'lookahead:continue', flightId });
    if (res && res.ok) {
      r.held = false;
    } else {
      delete LA.state.results[flightId];
      LA.state.last = { status: 'closed', flightId };
    }
    saveCache();
    onUpdateFn();
  };

  // What the laptop twin (a brand-new visitor, same kind of device as the user) paid less than the user
  // for this flight, or null. The phone twin doesn't count here: the user can't become a phone.
  LA.newVisitorPrice = function (flightId) {
    const t = LA.state.twins[flightId];
    if (!t || t.status !== 'done' || t.verdict !== 'more') return null;
    const x = (t.twins || []).find((tw) => tw.persona === 'new_visitor' && tw.compared != null && tw.you_compared != null);
    return x && x.you_compared - x.compared >= 1 ? { price: x.compared, you: x.you_compared, at: x.compared_at } : null;
  };

  // "Book as a new visitor": open this search in a private window, where the site doesn't know the user.
  LA.openAsNewVisitor = async function (flightId) {
    if (!LA.newVisitorPrice(flightId) || !LA.state.searchUrl) return { error: 'nothing to open' };
    return (await P.send({ type: 'twin:fresh-window', url: LA.state.searchUrl })) || { error: 'no reply' };
  };

  // The user tapped "Real price" on one flight: take only that flight to the payment page.
  LA.start = async function (flightId) {
    if (LA.state.status !== 'ready' || !flightId) return;
    const adapter = LA.adapterFor(location.href);
    // Read the card again: the list may have changed since the page settled (filters, sorting, scrolling).
    const fresh = adapter && onSearchPage() ? listFlights(adapter) : [];
    const card = fresh.find((f) => f.id === flightId);
    if (!card) return;
    const flight = publicFlight(card);
    LA.state.flights = LA.state.flights.filter((f) => f.id !== flightId).concat(flight);
    delete LA.state.results[flightId];
    Object.assign(LA.state, { status: 'running', current: flightId, last: null });
    onUpdateFn();

    const res = await P.send({ type: 'lookahead:start', site: LA.state.site, searchUrl: LA.state.searchUrl, flights: [flight] });
    if (!res || res.error) Object.assign(LA.state, { status: 'failed', current: null });
    onUpdateFn();
  };

  LA.openGroupQuote = async function (flightId) {
    const adapter = LA.adapterFor(location.href);
    if (location.hostname !== 'flight.yatra.com' || !adapter) return { error: 'Open a Yatra flight result first.' };
    const card = listFlights(adapter).find((f) => f.id === flightId);
    if (!card?.groupKey) return { error: 'This flight can no longer be identified on the results page.' };
    return P.send({ type: 'group:open', flight: { ...publicFlight(card), groupKey: card.groupKey }, date: adapter.searchDate?.() || '' });
  };

  // ---------------------------------------------------------------------------
  // Delays: how late each flight on the page usually is (backend, free sources only)
  // ---------------------------------------------------------------------------

  // Flights already asked about on this results page, so each is asked once.
  const delaysAsked = new Set();
  let delaysFailedAt = 0; // after a failed ask, wait before asking again

  async function loadDelays(adapter, flights) {
    const code = (fn) => {
      try {
        return fn ? String(fn() || '').toUpperCase().slice(0, 4) : '';
      } catch (e) {
        return ''; // no airport code: the backend says it can't match this flight
      }
    };
    const origin = code(adapter.origin);
    const destination = code(adapter.destination);
    const ask = flights.filter((f) => f.flightNo && !delaysAsked.has(f.id)).map((f) => ({
      id: String(f.id).slice(0, 60), flightNo: String(f.flightNo).slice(0, 12), departTime: String(f.departTime || '').slice(0, 5),
      origin, destination
    })).slice(0, 30);
    if (!ask.length || Date.now() - delaysFailedAt < 30000) return;
    ask.forEach((f) => delaysAsked.add(f.id));
    const searchUrl = LA.state.searchUrl;
    // The first look at a new airport downloads a week of its departures from OpenSky: allow time for it.
    const res = await P.backend('/delays', { body: { flights: ask }, timeout: 90000 }).catch(() => null);
    if (!res || !res.data || !res.data.flights) {
      ask.forEach((f) => delaysAsked.delete(f.id)); // backend down or slow: ask again in 30 s
      delaysFailedAt = Date.now();
      return;
    }
    if (LA.state.searchUrl !== searchUrl) return;
    LA.state.delays = Object.assign({}, LA.state.delays, res.data.flights);
    onUpdateFn();
  }

  // ---------------------------------------------------------------------------
  // Twin shopper: what would a brand-new visitor, or a phone, pay for this flight?
  // ---------------------------------------------------------------------------

  const cleanLines = (list) => (list || []).filter((l) => l.label && typeof l.amount === 'number')
    .map((l) => ({ label: l.label, amount: l.amount, preselected: !!l.preselected }));

  async function startTwins(flightId, result) {
    const flight = LA.state.flights.find((f) => f.id === flightId);
    if (!flight || DPB.state.readOnly) return;
    const searchUrl = LA.state.searchUrl;
    LA.state.twins[flightId] = { status: 'running' };
    onUpdateFn();
    const body = {
      site: LA.state.site,
      searchUrl,
      flight: { id: flight.id, label: flight.label || '', flightNo: flight.flightNo || '', departTime: flight.departTime || '', advertised: flight.advertised },
      // Prices only: the user's total and price lines from their own look-ahead. Never passenger details.
      you: { total: result.total, lines: cleanLines(result.lines) }
    };
    const cp = result.checkpoint;
    if (cp && typeof cp.total === 'number' && cp.total > 0) {
      body.you.checkpoint = { step: String(cp.step || '').slice(0, 40), total: cp.total, lines: cleanLines(cp.lines) };
    }
    const fail = (reason) => {
      if (LA.state.searchUrl !== searchUrl) return;
      LA.state.twins[flightId] = { status: 'failed', reason };
      onUpdateFn();
    };
    const res = await P.backend('/twins', { body, timeout: 10000 }).catch(() => null);
    if (!res || !res.data || !res.data.job) {
      return fail(res && /429/.test(res.error || '') ? 'The twin shopper is busy. Check the price again in a minute.'
        : 'The twin shopper needs the backend running on this computer.');
    }
    const job = res.data.job;
    const until = Date.now() + TWIN_GIVE_UP_MS;
    while (Date.now() < until && LA.state.searchUrl === searchUrl) {
      await U.sleep(TWIN_POLL_MS);
      const poll = await P.backend('/twins/' + job, { method: 'GET', timeout: 8000 }).catch(() => null);
      const data = poll && poll.data;
      if (!data) continue;
      if (LA.state.searchUrl !== searchUrl) return;
      LA.state.twins[flightId] = data;
      if (data.status === 'done') {
        saveCache();
        onUpdateFn();
        return;
      }
      onUpdateFn();
    }
    fail('The twin shopper took too long.');
  }

  const FEE_RE = /\b(fee|fees|charge|charges|surcharge|tax|taxes|gst|levy)\b/i;
  const FARE_RE = /\bfare\b/i;

  // The look-ahead results in the shape the overlay's "Real price at checkout" card already draws:
  // per-card tags ("At checkout ₹5,846 · Honest ₹5,198") and the list of what the site adds.
  LA.forecast = function () {
    const ok = LA.state.flights.map((f) => LA.state.results[f.id]).filter((r) => r && r.status === 'ok' && r.total > 0);
    if (!ok.length) return null;
    const adapter = LA.adapterFor(location.href);
    let live = [];
    try {
      live = adapter && adapter.listFlights ? adapter.listFlights() : [];
    } catch (e) { /* page changed under us: tags come back on the next scan */ }

    const cards = [];
    const shown = new Set(); // fees a result card already discloses are not "added at payment"
    for (const c of live) {
      const around = c.priceEl && DPB.snapshot.cardAround(c.priceEl);
      if (around) around.fees.forEach((fee) => shown.add(fee.key));
    }
    for (const f of LA.state.flights) {
      const r = LA.state.results[f.id];
      const card = live.find((c) => c.id === f.id);
      if (!r || r.status !== 'ok' || !card) continue;
      const picked = (r.lines || []).filter((l) => l.preselected && l.amount > 0);
      const extras = picked.reduce((s, l) => s + l.amount, 0);
      cards.push({ el: card.el, priceEl: card.priceEl, advertised: f.advertised, checkout: r.total, honest: r.total - extras,
        flightId: f.id, held: !!r.held, picked: picked.map((l) => ({ label: l.label, amount: l.amount })),
        twins: LA.state.twins[f.id] || null,
        // The payment page's own price lines, for the breakdown shown when hovering the real price.
        lines: (r.lines || []).filter((l) => l.label && typeof l.amount === 'number'),
        reachedStep: r.reachedStep || '' });
    }

    const sneaked = new Map();
    const lateFees = new Map();
    for (const r of ok) {
      for (const l of r.lines || []) {
        const key = U.key(l.label);
        if (!key || !(l.amount > 0)) continue;
        if (l.preselected) {
          if (!sneaked.has(key)) sneaked.set(key, { label: l.label, amount: l.amount });
        } else if (FEE_RE.test(l.label) && !FARE_RE.test(l.label)) {
          if (!lateFees.has(key)) lateFees.set(key, { label: l.label, amount: l.amount, shown: shown.has(key) });
        }
      }
    }
    // Leave out fees the cards already show, unless that would leave the overlay's list empty
    // (it then says "no checkout seen yet", which would be wrong).
    const hidden = Array.from(lateFees.values()).filter((f) => !f.shown);
    const fees = hidden.length || sneaked.size ? hidden : Array.from(lateFees.values());
    return {
      cards,
      profile: {
        lateFees: fees.map((f) => ({ label: f.label, amount: f.amount })),
        sneaked: Array.from(sneaked.values()),
        checkouts: ok.length,
        source: 'look-ahead to the payment page just now'
      }
    };
  };
})();
