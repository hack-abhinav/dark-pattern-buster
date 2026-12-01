/*
 * The Price Ledger: the agent's running receipt for one checkout.
 *
 * For every step it records each price line: the item, the amount, the step where it first
 * appeared, and whether the user chose it or the site picked it. That is what lets the rules
 * catch drip pricing (a fee that appears late) and basket sneaking (an extra nobody chose)
 * even when they happen on different pages.
 */
(function () {
  'use strict';

  const DPB = window.DPB;
  const U = DPB.util;
  const P = DPB.platform;
  const L = (DPB.ledger = {});

  const SESSION_TTL = 45 * 60 * 1000;
  const touched = new WeakSet(); // inputs the user really clicked (event.isTrusted)
  const storeKey = () => 'checkout:' + location.host;
  let session = null;
  const quoteKey = 'dpb:price-check';
  let pendingQuote = null;
  let quoteState = null;

  function saveQuote() {
    if (P.isExtension) {
      P.send({ type: 'price:set', quote: quoteState });
      return;
    }
    try { sessionStorage.setItem(quoteKey, JSON.stringify(quoteState)); } catch (_) { /* Only this page can retain it. */ }
  }

  function resetQuote() {
    pendingQuote = null;
    if (quoteState) {
      quoteState = null;
      saveQuote();
    }
  }

  // Compare stable snapshots in the same browser tab using integer paise.
  L.observePrice = function (snap, rescan) {
    if (snap.step === 'Done' || (!snap.summary && snap.step === 'Search')) resetQuote();
    if (!snap.summary || snap.step === 'Done' || !Number.isFinite(snap.total)) {
      pendingQuote = null;
      return null;
    }
    const lines = snap.summary.lines;
    if (!lines.length || lines.some((line) => !line.key || !Number.isFinite(line.amount)) ||
        new Set(lines.map((line) => line.key)).size !== lines.length) {
      pendingQuote = null;
      return null;
    }
    const total = Math.round(snap.total * 100);
    const listed = lines.reduce((sum, line) => sum + Math.round(line.amount * 100), 0);
    const now = Date.now();
    const previous = quoteState && now - quoteState.at < SESSION_TTL ? quoteState : null;
    const same = (quote) => quote && quote.total === total && quote.listed === listed;
    if (same(previous)) {
      pendingQuote = null;
      return previous.alert;
    }
    if (!same(pendingQuote)) {
      pendingQuote = { total, listed, at: now };
      rescan();
      return null;
    }
    if (now - pendingQuote.at < 600) {
      rescan();
      return null;
    }
    const residual = Math.max(0, total - listed);
    const unexplained = previous && Math.min(total - previous.total, residual - Math.max(0, previous.total - previous.listed));
    const alert = unexplained > 100
      ? { before: previous.total / 100, after: total / 100, unexplained: unexplained / 100 }
      : previous && previous.alert && residual >= Math.round(previous.alert.unexplained * 100)
        ? previous.alert : null;
    quoteState = { host: location.host, total, listed, at: now, alert };
    pendingQuote = null;
    saveQuote();
    return alert;
  };

  function fresh() {
    return {
      id: U.id(),
      site: location.host,
      startedAt: Date.now(),
      updatedAt: Date.now(),
      steps: [], // [{ name, at }]
      advertised: null, // { amount, text } from the product the user picked
      disclosed: [], // fees the site showed upfront, next to the advertised price
      items: {}, // key → { label, amount, firstStep, origin: 'site' | 'user' | 'unknown', compulsory }
      findings: {}, // id → finding summary, for every step of this checkout
      fixed: {}, // id → true once "Fix it" handled it
      timers: {}, // countdown key → { seconds, at }
      timerResets: {},
      claims: {}, // scarcity claim key → number of page loads it appeared on
      aiCache: {}, // text hash → AI verdict
      maxTotal: null,
      saved: 0, // rupees saved by fixes, confirmed against the site's own total
      done: false
    };
  }

  L.init = async function () {
    if (P.isExtension) {
      const { quote } = await P.send({ type: 'price:get' });
      quoteState = quote && quote.host === location.host ? quote : null;
    } else {
      try { quoteState = JSON.parse(sessionStorage.getItem(quoteKey)); } catch (_) { quoteState = null; }
    }
    const stored = await P.get('session', storeKey());
    const step = DPB.snapshot.step();
    const live = stored && Date.now() - stored.updatedAt < SESSION_TTL;
    if (live && (!stored.done || step === 'Done')) session = stored;
    else session = fresh();
    DPB.state.session = session;
    L.enterStep(step);
    L.siteProfile = await loadSiteProfile();
    return session;
  };

  // The user continued from a look-ahead tab: this panel didn't see the earlier steps, but the look-ahead
  // did. Start from the flight's advertised fare, and mark the lines the site pre-selected as the site's
  // choice, so they're flagged as basket sneaking with a fix.
  L.seedFromLookahead = function (h) {
    const f = h && h.flight;
    if (f && f.advertised > 0 && (!session.advertised || session.advertised.guessed)) {
      session.advertised = { amount: f.advertised, text: U.short(f.label || 'Advertised fare', 60), at: Date.now() };
    }
    for (const l of (h && h.preselected) || []) {
      const key = U.key(l.label);
      if (!key) continue;
      const item = session.items[key] || (session.items[key] = { key, firstStep: 0, origin: 'site', label: l.label, amount: l.amount });
      if (item.origin !== 'user') item.origin = 'site';
    }
    L.save();
  };

  L.enterStep = function (name) {
    const last = session.steps[session.steps.length - 1];
    if (!last || last.name !== name) session.steps.push({ name, at: Date.now() });
    L.save();
  };

  // Index of the first time this step was visited in this checkout.
  L.stepIndex = function (name) {
    const i = session.steps.findIndex((s) => s.name === name);
    return i === -1 ? session.steps.length : i;
  };

  const persist = async () => {
    session.updatedAt = Date.now();
    await P.set('session', storeKey(), session);
  };
  L.save = U.schedule(persist, 300);
  L.saveNow = persist;

  // ---------------------------------------------------------------------------
  // What the user really did
  // ---------------------------------------------------------------------------

  L.touched = (el) => touched.has(el);

  function markTouched(e) {
    if (!e.isTrusted || !e.target || U.isOurs(e.target)) return;
    const t = e.target;
    let input = null;
    if (t.matches && t.matches('input, select')) input = t;
    else if (t.closest && t.closest('label')) input = t.closest('label').querySelector('input, select');
    if (!input) return;
    touched.add(input);
    if (input.type === 'radio' && input.name) {
      document.querySelectorAll(`input[type="radio"][name="${CSS.escape(input.name)}"]`).forEach((r) => touched.add(r));
    }
  }

  // When the user picks a product on a listing page, remember its advertised price and any fees shown with it.
  function capturePick(e) {
    if (!e.isTrusted) return;
    const btn = e.target.closest && e.target.closest('button, a[href], [role="button"], input[type="submit"]');
    if (!btn || U.isOurs(btn) || U.inPaymentArea(btn)) return;
    const snap = DPB.state.snapshot;
    if (snap && snap.summary) return; // already in the checkout itself
    const card = DPB.snapshot.cardAround(btn);
    if (!card) return;
    session.advertised = { amount: card.advertised, text: card.text, at: Date.now() };
    session.disclosed = card.fees;
    session.items = {};
    session.automaticChecks = 0;
    session.manualChecks = 0;
    resetQuote();
    persist();
  }

  // Where each add-on came from: the last thing the user clicked before a new price line appeared
  // ("Add Now" in "Secure Your Trip"). Kept in memory for this page (L.sources: item key → element) and,
  // as words only, on the item (item.via) so the panel can say where it was added after a reload.
  let lastClick = null; // { el, at, text, section, boxes: [{ el, text }] }
  L.sources = new Map();
  const CLICKABLE = 'button, a[href], [role="button"], [role="checkbox"], [role="radio"], label, input[type="checkbox"], input[type="radio"]';

  function rememberClick(e) {
    if (!e.isTrusted || !e.target || U.isOurs(e.target)) return;
    const el = e.target.closest && e.target.closest(CLICKABLE);
    if (!el || U.inPaymentArea(el)) return;
    // Everything as it is at the click: "Add Now" often turns into "Added" or "Remove", or disappears.
    const boxes = [];
    for (let box = el, i = 0; i < 6 && box && box !== document.body; i++, box = box.parentElement) {
      const text = U.text(box);
      boxes.push({ el: box, text });
      if (text.length > 600) break;
    }
    lastClick = { el, at: Date.now(), text: U.short(U.text(el) || el.getAttribute('aria-label') || '', 40), section: L.sectionOf(el), boxes };
  }

  // Did this click add that line? Not a step button ("Continue" can make a late fee appear), and the
  // line's words ("insurance") appeared in the clicked control's own card or section at the time.
  // Returns the element to point at later (the button, or its card if the button is gone), or null.
  const STEP_RE = /^(continue|next|proceed|back|book|review|go to|skip)\b/i;
  function clickAdded(click, label) {
    if (STEP_RE.test(click.text)) return null;
    const box = click.boxes.find((b) => U.shareToken(label, b.text));
    if (!box) return null;
    if (click.el.isConnected) return click.el;
    // The button is gone: its innermost card still on the page that mentions the add-on, else any.
    const live = click.boxes.filter((b) => b.el.isConnected);
    const card = live.find((b) => U.shareToken(label, b.text)) || live[0];
    return card ? card.el : box.el;
  }
  L.cardOf = function (el, label) {
    let box = el;
    for (let i = 0; i < 6 && box && box.parentElement && box.parentElement !== document.body; i++) {
      if (label && U.shareToken(label, U.text(box))) return box;
      if (U.text(box.parentElement).length > 600) break;
      box = box.parentElement;
    }
    return box || el;
  };

  // The heading of the section around an element ("Secure Your Trip"), for "added in …".
  L.sectionOf = function (el) {
    for (let box = el; box && box !== document.body; box = box.parentElement) {
      const h = box.querySelector && box.querySelector('h1, h2, h3, h4, [role="heading"]');
      if (h && !U.isOurs(h) && U.visible(h)) return U.short(U.text(h), 40);
    }
    return '';
  };

  L.listen = function () {
    document.addEventListener('click', markTouched, true);
    document.addEventListener('change', markTouched, true);
    document.addEventListener('click', capturePick, true);
    document.addEventListener('click', rememberClick, true);
  };

  // ---------------------------------------------------------------------------
  // Update the ledger from a page snapshot
  // ---------------------------------------------------------------------------

  // A checked checkbox / radio button on this page that matches a price line.
  function linkedInput(line, snap) {
    return snap.choices.find((c) =>
      (c.kind === 'checkbox' || c.kind === 'radio') && c.checked && c.price === line.amount && U.shareToken(line.label, c.text)
    ) || null;
  }

  L.update = function (snap) {
    if (snap.total != null) session.maxTotal = Math.max(session.maxTotal || 0, snap.total);
    if (!snap.summary) return;
    if (!session.advertised) {
      const fare = snap.summary.lines.find((l) => /\b(fare|ticket|base|price)\b/i.test(l.label));
      if (fare) session.advertised = { amount: fare.amount, text: fare.label, guessed: true };
    }
    const idx = L.stepIndex(snap.step);
    for (const line of snap.summary.lines) {
      if (!(line.amount > 0) || !line.key) continue;
      const linked = linkedInput(line, snap);
      let item = session.items[line.key];
      const isNew = !item || item.removed;
      if (!item) item = session.items[line.key] = { key: line.key, firstStep: idx, origin: 'unknown' };
      // A new line right after a click: that click added it (and it's the user's choice).
      const source = isNew && lastClick && Date.now() - lastClick.at < 6000 ? clickAdded(lastClick, line.label) : null;
      if (source) {
        L.sources.set(line.key, source);
        item.via = { text: lastClick.text, section: lastClick.section };
        if (item.origin === 'unknown') item.origin = 'user';
        item.removed = false;
      }
      item.label = line.label;
      item.amount = line.amount;
      // No control on its row, and nobody clicked anything to add it: a compulsory charge. (An add-on the
      // user added elsewhere on the page, like Yatra's "Add Now", isn't one.)
      item.compulsory = !linked && line.controls.length === 0 && !item.via;
      if (item.origin !== 'user') {
        if (linked) item.origin = L.touched(linked.el) ? 'user' : 'site';
        else if (line.controls.some((c) => L.touched(c))) item.origin = 'user';
      }
      line.item = item;
      line.linked = linked;
    }
    L.save();
  };

  L.recordFindings = function (findings) {
    for (const f of findings) {
      if (f.status === 'checking') continue;
      session.findings[f.id] = {
        id: f.id, pattern: f.pattern, title: f.title, explain: f.explain, cost: f.cost, saving: f.saving,
        confidence: f.confidence, source: f.source, step: f.step, status: session.fixed[f.id] ? 'fixed' : f.status,
        itemLabel: f.itemLabel || null, quote: f.quote || null
      };
    }
    L.save();
  };

  // ---------------------------------------------------------------------------
  // Site profiles and Fairness Score
  // ---------------------------------------------------------------------------

  DPB.fairness = function (findings) {
    let score = 100;
    for (const f of findings) {
      if (f.confidence === 'high') score -= f.cost > 0 ? 15 : 10;
      else score -= 4;
    }
    return Math.max(5, Math.min(100, Math.round(score)));
  };

  async function loadSiteProfile() {
    const local = await P.get('local', 'site:' + location.host);
    const res = await P.backend('/site-info?site=' + encodeURIComponent(location.host), { method: 'GET', timeout: 2500 });
    const remote = res && res.data ? res.data : null;
    const merge = (field) => {
      const out = {};
      [local, remote].forEach((p) => (p && p[field] ? p[field] : []).forEach((f) => { out[U.key(f.label)] = f; }));
      return Object.values(out);
    };
    if (!local && !remote) return null;
    return {
      fairness: remote && remote.checkouts ? remote.fairness_score : local ? local.fairness_score : null,
      checkouts: Math.max((remote && remote.checkouts) || 0, (local && local.checkouts) || 0),
      lateFees: merge('late_fees'), // compulsory fees shown only at a later step
      sneaked: merge('sneaked_extras'), // paid extras the site pre-selects (removable)
      source: remote && remote.checkouts ? 'backend' : 'this browser'
    };
  }

  // On a listing page, before anything is picked: what each product will really cost at checkout,
  // using what earlier checkouts on this site taught us (this browser, or every user via the backend).
  const PICK_RE = /^(select|book|book now|choose|choose fare|view deal|continue)$/i;
  L.forecast = function () {
    const p = L.siteProfile;
    if (!p || (!p.lateFees.length && !p.sneaked.length)) return { cards: [], profile: p };
    const buttons = Array.from(document.querySelectorAll('button, a[href], [role="button"], input[type="submit"]'))
      .filter((b) => !U.isOurs(b) && !U.inPaymentArea(b) && U.visible(b) && PICK_RE.test((b.innerText || b.value || '').trim()));
    const seen = new Set();
    const cards = [];
    for (const b of buttons) {
      const c = DPB.snapshot.cardAround(b);
      if (!c || seen.has(c.el)) continue;
      seen.add(c.el);
      const shown = new Set(c.fees.map((f) => f.key));
      const late = p.lateFees.filter((f) => !shown.has(U.key(f.label))).reduce((sum, f) => sum + f.amount, 0);
      const extras = p.sneaked.reduce((sum, f) => sum + f.amount, 0);
      cards.push({ el: c.el, priceEl: c.priceEl, advertised: c.advertised, honest: c.advertised + late, checkout: c.advertised + late + extras });
    }
    return { cards, profile: p };
  };

  // The checkout ended: keep what we learned about this site, and send an anonymised summary.
  L.finish = async function () {
    if (session.done) return;
    session.done = true;
    const findings = Object.values(session.findings);
    const lateFees = findings.filter((f) => f.pattern === 'drip_pricing' && f.itemLabel)
      .map((f) => ({ label: f.itemLabel, amount: f.cost }));
    const sneaked = findings.filter((f) => f.pattern === 'basket_sneaking' && f.cost > 0)
      .map((f) => ({ label: f.itemLabel || f.title, amount: f.cost }));
    const fairness = DPB.fairness(findings);
    const prev = (await P.get('local', 'site:' + location.host)) || { checkouts: 0 };
    await P.set('local', 'site:' + location.host, {
      site: location.host,
      checkouts: (prev.checkouts || 0) + 1,
      fairness_score: fairness,
      late_fees: lateFees.length ? lateFees : prev.late_fees || [],
      sneaked_extras: sneaked.length ? sneaked : prev.sneaked_extras || []
    });
    // Anonymised: no names, no booking IDs, no payment details. Just price lines and findings.
    P.backend('/ledger-summary', {
      body: {
        session: session.id,
        site: location.host,
        advertised: session.advertised ? session.advertised.amount : null,
        max_total: session.maxTotal,
        saved: session.saved,
        lines: Object.values(session.items).map((i) => ({
          item: i.label, amount: i.amount, step: (session.steps[i.firstStep] || {}).name || null, origin: i.origin,
          outcome: i.removed ? 'removed' : 'kept'
        })),
        findings: findings.map((f) => ({ pattern: f.pattern, cost: f.cost, confidence: f.confidence, item: f.itemLabel })),
        late_fees: lateFees
      },
      timeout: 4000
    });
    await persist();
  };
})();
