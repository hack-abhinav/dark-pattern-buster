/*
 * The overlay: the agent's panel on the right of the checkout, plus small highlights next to each trick.
 *
 * Everything lives in a shadow root, so the website's CSS can't restyle it and the agent's own UI is
 * never confused with the page. Labels, clear buttons and plain-language rewrites are drawn here,
 * on top of the page, instead of being written into the page.
 */
(function () {
  'use strict';

  const DPB = window.DPB;
  const U = DPB.util;
  const P = DPB.platform;
  const O = (DPB.overlay = {});

  let root = null; // shadow root
  let host = null;
  let layer = null; // highlights
  let panel = null;
  const markers = new Map(); // finding id → marker elements
  let forecastTags = []; // [{ key, item, wrap, btn, tag, go }] real-price tags and buttons on listing pages
  const ui = { collapsed: false, complaint: false, busy: false, message: null, open: null, earlier: false };
  let onFix = null;
  let onUndo = null;
  let lastHtml = '';

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483646; }
    .box { position: fixed; border: 2px dashed #e11d48; border-radius: 6px; pointer-events: none; }
    .box.medium { border-color: #d97706; }
    .box.fixed { border: 2px solid #16a34a; }
    .badge { position: fixed; min-width: 20px; height: 20px; padding: 0 5px; border-radius: 10px; background: #e11d48; color: #fff;
      font: 700 12px/20px system-ui, sans-serif; text-align: center; box-shadow: 0 2px 6px rgba(0,0,0,.25); }
    .badge.medium { background: #d97706; }
    .badge.fixed { background: #16a34a; }
    .tag { position: fixed; padding: 3px 8px; border-radius: 6px; background: #16a34a; color: #fff; font: 700 12px/1.4 system-ui, sans-serif;
      white-space: nowrap; box-shadow: 0 2px 8px rgba(0,0,0,.2); }
    .proxy { position: fixed; pointer-events: auto; cursor: pointer; border: 2px solid #14213d; background: #fff; color: #14213d;
      border-radius: 10px; font: 700 16px/1 system-ui, sans-serif; padding: 0 18px; box-shadow: 0 4px 14px rgba(0,0,0,.18); }
    .proxy small { display: block; font-size: 10px; font-weight: 600; color: #16a34a; margin-top: 3px; }
    .proxy:hover { background: #f1f5ff; }

    .panel { position: fixed; top: 16px; right: 16px; bottom: 16px; width: 344px; z-index: 2147483647; display: flex; flex-direction: column;
      background: #fff; color: #14213d; border-radius: 14px; box-shadow: 0 18px 50px rgba(20,33,61,.28); overflow: hidden;
      font: 14px/1.45 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
    .panel[hidden] { display: none; }
    header { display: flex; align-items: center; gap: 10px; padding: 10px 12px; background: #14213d; color: #fff; }
    .logo { width: 30px; height: 30px; border-radius: 8px; background: #16a34a; display: grid; place-items: center; font-weight: 900; font-size: 11px; }
    .title { flex: 1; min-width: 0; }
    .title b { display: block; font-size: 14px; }
    .title small { opacity: .7; display: block; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .score { font-size: 12px; font-weight: 700; padding: 3px 8px; border-radius: 999px; background: rgba(255,255,255,.14); white-space: nowrap; }
    .score.low { background: #e11d48; }
    .icon { background: rgba(255,255,255,.12); color: #fff; border: 0; width: 26px; height: 26px; border-radius: 7px; cursor: pointer; font-size: 15px; }
    .body { flex: 1; overflow: auto; padding: 12px 12px 4px; }
    .hero { border-radius: 12px; padding: 12px; margin-bottom: 14px; background: #f5f7fb; }
    .hero.bad { background: #fff1f3; }
    .hero.good { background: #ecfdf3; }
    .pline { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
    .pline span { color: #5b6475; font-size: 13px; }
    .pline b { font-size: 22px; font-variant-numeric: tabular-nums; }
    .pline.small b { font-size: 14px; font-weight: 600; color: #5b6475; }
    .hero.bad .pline.pay b { color: #e11d48; }
    .pline.honest b { color: #15803d; }
    .hero p { margin: 6px 0 0; font-size: 12.5px; color: #374151; }
    .hero p.ok { color: #15803d; font-weight: 600; }
    .hero p.warn, .hero .warn { color: #b45309; font-weight: 600; }
    .fixrow { display: flex; gap: 8px; margin-top: 10px; align-items: center; }
    button.primary { flex: 1; border: 0; border-radius: 10px; padding: 11px 12px; font: inherit; font-weight: 800; font-size: 15px; cursor: pointer; background: #16a34a; color: #fff; }
    button.primary:disabled { background: #a7c4b2; cursor: not-allowed; }
    button.link { background: none; border: 0; padding: 4px; color: #2563eb; font: inherit; font-size: 13px; cursor: pointer; }
    button.link:disabled { color: #9ca3af; cursor: not-allowed; }
    h3 { font-size: 12px; text-transform: uppercase; letter-spacing: .5px; color: #5b6475; margin: 0 0 6px; display: flex; justify-content: space-between; }
    ul { list-style: none; margin: 0 0 12px; padding: 0; display: grid; gap: 6px; }
    li { border: 1px solid #e3e6ec; border-left: 4px solid #e11d48; border-radius: 9px; padding: 7px 9px; }
    li.medium { border-left-color: #d97706; }
    li.fixed { border-left-color: #16a34a; background: #f3fbf6; }
    li.checking { border-left-color: #94a3b8; }
    .top { display: flex; gap: 7px; align-items: center; cursor: pointer; }
    .num { flex: none; display: inline-grid; place-items: center; min-width: 18px; height: 18px; border-radius: 9px; background: #e11d48; color: #fff; font-size: 11px; font-weight: 700; }
    li.medium .num { background: #d97706; }
    li.fixed .num { background: #16a34a; }
    li.checking .num { background: #94a3b8; }
    .top b { flex: 1; font-size: 13px; font-weight: 600; }
    .cost { font-weight: 800; color: #e11d48; white-space: nowrap; font-size: 13px; }
    li.fixed .cost { color: #16a34a; text-decoration: line-through; }
    .pill { font-size: 10.5px; font-weight: 700; padding: 1px 6px; border-radius: 6px; background: #fef3c7; color: #92400e; white-space: nowrap; }
    .more { margin: 6px 0 2px 25px; font-size: 12.5px; color: #374151; }
    .more p { margin: 0 0 5px; }
    .t { display: inline-block; font-size: 10.5px; padding: 1px 6px; border-radius: 6px; background: #14213d; color: #fff; }
    .switch { flex: none; display: flex; }
    .switch input { width: 15px; height: 15px; accent-color: #16a34a; cursor: pointer; margin: 0; }
    .empty { color: #5b6475; font-size: 13px; margin: 0 0 12px; }
    .tools { display: flex; gap: 6px; align-items: center; margin-bottom: 10px; }
    button.ghost { border: 1px solid #d6dae3; background: #fff; color: #14213d; border-radius: 8px; padding: 6px 9px; font: inherit; font-size: 12.5px; font-weight: 600; cursor: pointer; }
    button.ghost[aria-pressed="true"] { background: #14213d; color: #fff; border-color: #14213d; }
    .seg { display: inline-flex; }
    .seg button.ghost { border-radius: 0; }
    .seg button.ghost:first-child { border-radius: 8px 0 0 8px; }
    .seg button.ghost:last-child { border-radius: 0 8px 8px 0; border-left: 0; }
    .complaint textarea { width: 100%; height: 170px; font: 12px/1.45 ui-monospace, Menlo, monospace; border: 1px solid #d6dae3; border-radius: 8px; padding: 8px; resize: vertical; }
    .complaint .tools { margin-top: 6px; }
    .complaint a { color: #2563eb; font-size: 13px; }
    footer { padding: 7px 12px 9px; border-top: 1px solid #eef0f5; font-size: 11.5px; color: #5b6475; }
    footer b { color: #14213d; }
    .msg { font-size: 12px; color: #15803d; margin: 0 0 8px; }
    .msg.alert { color: #92400e; background: #fffbeb; border: 1px solid #fcd34d; border-radius: 8px; padding: 8px 10px; }
    .bubble { position: fixed; right: 16px; bottom: 16px; z-index: 2147483647; border: 0; border-radius: 999px; padding: 10px 14px; cursor: pointer;
      background: #14213d; color: #fff; font: 700 14px/1 system-ui, sans-serif; box-shadow: 0 10px 30px rgba(20,33,61,.35); }
    .bubble span { background: #e11d48; border-radius: 999px; padding: 2px 7px; margin-left: 6px; }
    .bubble[hidden] { display: none; }
    .fwrap { position: fixed; display: flex; gap: 6px; align-items: center; }
    .fbtn { pointer-events: auto; cursor: pointer; border: 1px solid #14213d; border-radius: 7px; padding: 4px 9px; background: #fff; color: #14213d;
      font: 700 12px/1.35 system-ui, sans-serif; box-shadow: 0 4px 12px rgba(20,33,61,.2); white-space: nowrap; }
    .fbtn:hover:not(:disabled) { background: #14213d; color: #fff; }
    .fbtn:disabled { cursor: default; opacity: .55; }
    .fbtn.go { background: #15803d; border-color: #15803d; color: #fff; }
    .fbtn.go:hover { background: #166534; border-color: #166534; color: #fff; }
    .fbtn.fresh { background: #fff; border-color: #15803d; color: #15803d; }
    .fbtn.fresh:hover { background: #15803d; border-color: #15803d; color: #fff; }
    .ftag { position: static; padding: 4px 9px; border-radius: 7px; background: #14213d; color: #fff; font: 600 12px/1.35 system-ui, sans-serif;
      white-space: nowrap; box-shadow: 0 4px 12px rgba(20,33,61,.3); pointer-events: auto; cursor: help; }
    .ftag:focus-visible { outline: 3px solid #93c5fd; outline-offset: 2px; }
    .tip { position: fixed; width: 300px; padding: 10px 12px; border-radius: 10px; background: #fff; color: #14213d; border: 1px solid #d6dae3;
      box-shadow: 0 16px 40px rgba(20,33,61,.28); font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; pointer-events: none; }
    .tip[hidden] { display: none; }
    .tip-head { display: flex; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
    .tip-head span { color: #5b6475; font-size: 12px; }
    .tip ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0; }
    .tip li { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; padding: 4px 0; border: 0; border-radius: 0;
      border-bottom: 1px dashed #e3e6ec; background: none; cursor: default; }
    .tip li small { display: block; font-size: 11px; color: #5b6475; }
    .tip li small.bad { color: #e11d48; font-weight: 600; }
    .tip li small.good, .tip li.good b { color: #15803d; }
    .tip li b { font-variant-numeric: tabular-nums; white-space: nowrap; }
    .tip li.sum { font-weight: 700; border-bottom: 0; }
    .tip li.good { border-bottom: 0; font-weight: 700; }
    .tip p { margin: 6px 0 0; font-size: 12px; }
    .tip p.muted { color: #5b6475; font-size: 11.5px; }
    .ftag b { color: #86efac; font-weight: 800; }
    .ftag small { color: #cbd5e1; font-size: 11px; }
    .ftag .twin { display: block; margin-top: 2px; font-size: 11.5px; color: #e2e8f0; }
    .ftag .twin.bad { color: #fda4af; font-weight: 700; }
    .ftag .twin.good { color: #86efac; }
    .fdelay { padding: 3px 8px; border-radius: 7px; background: #fff; color: #374151; border: 1px solid #d6dae3; font: 600 11.5px/1.35 system-ui, sans-serif;
      white-space: nowrap; box-shadow: 0 4px 12px rgba(20,33,61,.15); }
    .fdelay.late { background: #fff7ed; border-color: #fdba74; color: #9a3412; }
    .fdelay.muted { color: #6b7280; font-weight: 500; }
    .bk li { border: 0; border-bottom: 1px dashed #e3e6ec; border-radius: 0; padding: 5px 2px; display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
    .bk li span { min-width: 0; }
    .bk li small { display: block; font-size: 11px; color: #5b6475; }
    .bk li small.bad { color: #e11d48; font-weight: 700; }
    .bk li small.warn { color: #b45309; font-weight: 600; }
    .bk li small.good { color: #15803d; }
    .bk li b { font-variant-numeric: tabular-nums; white-space: nowrap; }
    .bk li.line { cursor: pointer; }
    .bk li.line:hover { background: #f5f8ff; }
    .bk .amt { display: grid; justify-items: end; gap: 1px; }
    .bk .rm { padding: 0; font-size: 12px; color: #e11d48; font-weight: 600; }
    .pulse { position: fixed; border: 2px solid #2563eb; border-radius: 10px; pointer-events: none; }
    .bk li.tot { border-bottom: 0; font-weight: 700; }
    .change { margin: 0 0 10px; padding: 7px 10px; border-radius: 9px; background: #fffbeb; border: 1px solid #fde68a; font-size: 13px; color: #374151; }
    .change b.up { color: #e11d48; }
    .change b.down { color: #15803d; }
    .twinblock { margin-top: 10px; padding-top: 10px; border-top: 1px solid rgba(20,33,61,.12); }
    .twins { margin: 8px 0 0; padding: 0; list-style: none; display: grid; gap: 3px; }
    .twins li { border: 0; padding: 0; display: flex; justify-content: space-between; gap: 8px; font-size: 12.5px; }
    .twins li b { font-variant-numeric: tabular-nums; }
    .twins li.you.more b { color: #e11d48; }
    .twins li.you.less b { color: #15803d; }
    .twinbtn { margin-top: 8px; width: 100%; border: 0; border-radius: 10px; padding: 9px 12px; font: inherit; font-weight: 800; font-size: 14px; cursor: pointer; background: #16a34a; color: #fff; }
    .twinbtn:hover { background: #15803d; }
    .wording-review label, .wording-review select, .wording-review p { width: 100%; }
    .wording-review select { margin-top: 4px; }
  `;

  // Is this tab Incognito? Content scripts get no chrome.extension in Manifest V3, so ask the background
  // (it sees sender.tab.incognito) once per page. Until it answers, Incognito-only choices stay hidden.
  let incognito = null;
  let askedIncognito = false;
  function inIncognito() {
    if (!askedIncognito && P.isExtension) {
      askedIncognito = true;
      P.send({ type: 'tab:incognito' }).then((res) => {
        incognito = typeof res?.incognito === 'boolean' ? res.incognito : null;
        if (incognito === false) O.render();
      });
    }
    return incognito;
  }

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const money = (n) => (n == null ? '—' : U.rupee(n));

  O.mount = function (opts) {
    onFix = opts.onFix;
    onUndo = opts.onUndo;
    host = document.createElement('div');
    host.setAttribute('data-dpb-ui', '');
    host.id = 'dark-pattern-buster';
    document.documentElement.appendChild(host);
    root = host.attachShadow({ mode: 'closed' });
    root.innerHTML = `<style>${CSS}</style><div class="layer"></div><aside class="panel" role="complementary" aria-label="Dark Pattern Buster"></aside><button class="bubble" hidden></button>`;
    layer = root.querySelector('.layer');
    panel = root.querySelector('.panel');
    root.querySelector('.bubble').addEventListener('click', () => toggle(false));
    panel.addEventListener('click', onPanelClick);
    panel.addEventListener('change', onPanelChange);
    const reposition = () => requestAnimationFrame(positionMarkers);
    window.addEventListener('scroll', reposition, { passive: true, capture: true });
    window.addEventListener('resize', () => { dock(); reposition(); }, { passive: true });
    dock();
  };

  // Give the panel its own space on wide screens instead of covering the page.
  function dock() {
    const wide = window.innerWidth >= 1180 && !ui.collapsed;
    document.documentElement.style.setProperty('margin-right', wide ? '376px' : '', wide ? 'important' : '');
  }

  function toggle(collapse) {
    ui.collapsed = collapse;
    panel.hidden = collapse;
    root.querySelector('.bubble').hidden = !collapse;
    dock();
    O.render();
  }

  // ---------------------------------------------------------------------------
  // Data for the panel
  // ---------------------------------------------------------------------------

  function current() {
    const order = { high: 0, medium: 1 };
    return DPB.state.findings.slice().sort((a, b) =>
      (a.status === 'checking') - (b.status === 'checking') || order[a.confidence] - order[b.confidence] || (b.cost || 0) - (a.cost || 0));
  }

  function earlier() {
    const s = DPB.state.session;
    const here = new Set(DPB.state.findings.map((f) => f.id));
    const step = (DPB.state.snapshot || {}).step;
    // Earlier steps, plus anything on this step that "Fix it" already resolved.
    return Object.values(s.findings).filter((f) => !here.has(f.id) && (f.step !== step || s.fixed[f.id]));
  }

  const isFixed = (f) => !!DPB.state.session.fixed[f.id];
  const fixable = (f) => !!f.fix && !isFixed(f) && f.status !== 'checking';
  const enabled = (f) => (f.id in DPB.state.enabled ? DPB.state.enabled[f.id] : f.confidence === 'high');

  O.selectedFixes = () => current().filter((f) => fixable(f) && enabled(f));

  function prices() {
    const s = DPB.state.session;
    const snap = DPB.state.snapshot || {};
    const advertised = s.advertised ? s.advertised.amount : null;
    const siteTotal = snap.total != null ? snap.total : null;
    const pending = O.selectedFixes().reduce((sum, f) => sum + (f.saving || 0), 0);
    const profile = DPB.ledger.siteProfile;
    const shownKeys = new Set(((snap.summary && snap.summary.lines) || []).map((l) => l.key));
    const disclosedKeys = new Set((s.disclosed || []).map((d) => d.key));
    const lateFees = ((profile && profile.lateFees) || []).filter((f) => !shownKeys.has(U.key(f.label)) && !disclosedKeys.has(U.key(f.label)));
    const late = lateFees.reduce((sum, f) => sum + f.amount, 0);
    const base = siteTotal != null ? siteTotal : advertised;
    const honest = base != null ? base - pending + late : null;
    // More than the advertised price plus any fee shown upfront means something was added.
    const disclosed = (s.disclosed || []).reduce((sum, d) => sum + d.amount, 0);
    const inflated = siteTotal != null && advertised != null && siteTotal > advertised + disclosed;
    return { advertised, siteTotal, pending, late, lateFees, honest, inflated, saved: s.saved || 0 };
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  function findingHTML(f, n, live) {
    const pat = DPB.PATTERNS[f.pattern];
    const fixed = isFixed(f) || f.status === 'fixed';
    const cls = fixed ? 'fixed' : f.status === 'checking' ? 'checking' : f.confidence;
    const cost = f.cost > 0 ? `<span class="cost">+${money(f.cost)}</span>` : '';
    const pill = f.status === 'checking' ? '<span class="pill">checking…</span>'
      : !fixed && f.confidence !== 'high' ? '<span class="pill">maybe</span>' : '';
    const sw = live && !DPB.state.readOnly && fixable(f)
      ? `<label class="switch" title="Include in Fix it"><input type="checkbox" data-toggle="${esc(f.id)}" ${enabled(f) ? 'checked' : ''}></label>`
      : '';
    const open = ui.open === f.id;
    const fixText = fixed ? 'Fixed.' : live && f.fix && f.status !== 'checking' ? `Fix it will: ${f.fix.label.charAt(0).toLowerCase() + f.fix.label.slice(1)}.` : '';
    const more = open ? `
        <div class="more">
          <p>${esc(f.explain)}</p>
          ${fixText ? `<p><b>${esc(fixText)}</b></p>` : ''}
          <span class="t">CCPA #${pat.no} ${esc(pat.name)}</span>
        </div>` : '';
    return `
      <li class="${cls}">
        <div class="top" data-open="${esc(f.id)}" data-live="${live ? 1 : ''}">
          ${sw}<span class="num">${fixed ? '✓' : n}</span><b>${esc(f.title)}</b>${pill}${cost}
        </div>${more}
      </li>`;
  }

  function heroHTML(p, lf, sel) {
    const snap = DPB.state.snapshot || {};
    // Listing page: each flight has a "Real price?" button; the look-ahead checks only the one tapped.
    const la = DPB.lookahead && DPB.lookahead.state;
    const fc = DPB.state.forecast;
    if (!snap.summary && snap.step === 'Search') {
      const active = la && la.status !== 'idle' && la.status !== 'checking' && !DPB.state.readOnly;
      const flightName = (id) => {
        const f = la && la.flights.find((x) => x.id === id);
        return esc((f && f.label) || 'that flight');
      };
      const profileBtn = '<button class="link" data-profile>Add traveller details</button>';
      const parts = [];
      let cls = '';

      if (active && la.status === 'running') {
        parts.push(`<div class="pline"><span>Checking ${flightName(la.current)}…</span></div>
          <p>I'm taking it up to the payment page in a background tab and reading the final price. I never pay.</p>`);
      }
      if (active && la.status === 'failed') {
        parts.push(`<p class="warn">I couldn't start the real-price check. Reload the extension in chrome://extensions, then reload this page.</p>
          <div class="fixrow"><button class="link" data-lookahead-retry>Try again</button></div>`);
      }

      // What the last check ran into: a missing profile, a gender choice, a check / sign-in page, or an error.
      const last = active ? la.last : null;
      const noProfile = !!last && last.status === 'needs_user' && /traveller profile/i.test(last.reason || '');
      if (last && last.status === 'needs_user') {
        parts.push(`<p class="warn">I stopped on ${flightName(last.flightId)} in the tab I opened and left it for you: ${esc(last.reason || 'the site asked for a check or sign-in.')}</p>
          ${noProfile ? `<p>Save your details once and I'll fill the passenger form next time.</p><div class="fixrow">${profileBtn}</div>` : ''}`);
      } else if (last && last.status === 'closed') {
        parts.push(`<p class="warn">The payment page I kept for ${flightName(last.flightId)} was closed. Tap <b>Real price?</b> on it to check it again.</p>`);
      } else if (last && last.status === 'failed') {
        parts.push(`<p class="warn">I couldn't reach the payment page for ${flightName(last.flightId)}${last.reason ? ': ' + esc(last.reason) : '.'}</p>`);
      }

      const checked = !!(fc && fc.cards && fc.cards.length);
      if (checked) {
        const shownFees = (c) => {
          const around = c.priceEl && DPB.snapshot.cardAround(c.priceEl);
          return around ? around.fees.reduce((sum, f) => sum + f.amount, 0) : 0;
        };
        const hidden = fc.cards.some((c) => c.honest > c.advertised + shownFees(c));
        const prof = fc.profile || { lateFees: [], sneaked: [] };
        const fromLookahead = /look-ahead/.test(prof.source || '');
        const feeText = prof.lateFees.map((f) => `${money(f.amount)} ${esc(f.label.toLowerCase())}`).join(' + ');
        const extraText = prof.sneaked.map((f) => `${esc(f.label.replace(/\s*\(.*?\)/, ''))} ${money(f.amount)}`).join(', ');
        const n = fc.cards.length;
        cls = hidden ? 'bad' : 'good';
        parts.push(`<div class="pline"><span>${fromLookahead ? `Real price on ${n === 1 ? 'the flight' : `the ${n} flights`} you checked` : 'Real prices are on each result'}</span></div>
          <p>${fromLookahead ? `I took ${n === 1 ? 'it' : 'each one'} up to the payment page (without paying).` : 'From what this site added at checkout before.'}</p>
          ${hidden && feeText ? `<p>${n === 1 ? 'It adds' : 'Each adds'} <b>${feeText}</b> at payment. You can't remove it, so it's in the real price.</p>` : ''}
          ${extraText ? `<p>Clicking straight through also adds: ${extraText}. You can remove those.</p>` : ''}
          ${!hidden ? '<p>No hidden fees: every fee was already shown on this page.</p>' : ''}`);
        const twinParts = fc.cards.map(twinHTML).filter(Boolean);
        if (twinParts.length) {
          parts.push(twinParts.join(''));
          if (fc.cards.some((c) => c.twins && c.twins.verdict === 'more')) cls = 'bad';
        }
      }

      const held = checked && !DPB.state.readOnly ? fc.cards.filter((c) => c.held) : [];
      if (held.length) {
        const picked = held.some((c) => c.picked && c.picked.length);
        const dearer = DPB.lookahead && DPB.lookahead.newVisitorPrice ? held.filter((c) => DPB.lookahead.newVisitorPrice(c.flightId)) : [];
        parts.push(`<p>Tap <b>Continue</b> next to ${held.length === 1 ? 'its' : 'a'} real price to go straight to the payment page I reached, with your details already filled in.${
          picked ? ' That page still has the extras the site pre-selected, so remove them there before you pay.' : ''}${
          dearer.length ? ` Continue keeps <b>your</b> price. To pay what a new visitor pays, tap <b>Book as a new visitor</b> instead.` : ''}</p>`);
      }
      if (active && la.status === 'ready') {
        parts.push(checked
          ? '<p>Tap <b>Real price?</b> on another flight to check it too.</p>'
          : `<div class="pline"><span>What will a flight really cost?</span></div>
             <p>Tap <b>Real price?</b> on the flight you want. I'll take only that flight up to the payment page in a background tab and read the final price. I never pay.</p>`);
        const anyDelay = Object.values(la.delays || {}).some((d) => d.source !== 'none');
        parts.push(anyDelay ? '<p>⏱ Under each flight: how late that exact flight has been on recent days. Hover it to see each day.</p>' : delayNote(la));
      }
      if (active && la.needsProfile && !noProfile && (la.status === 'ready' || la.status === 'running')) {
        parts.push(la.usesProfile ? '<p>I\'ll fill in your saved traveller details on the passenger form.</p>'
          : `<p>No saved traveller details, so I'll stop at the passenger form and leave that tab for you.</p><div class="fixrow">${profileBtn}</div>`);
      }
      return parts.length ? `<div class="hero ${cls}">${parts.join('')}</div>` : '';
    }
    if (p.advertised == null && p.siteTotal == null) return '';
    const fixedNow = lf && lf.ok && lf.expected > 0 && !p.pending;
    const cls = fixedNow ? 'good' : p.inflated || p.pending > 0 ? 'bad' : '';
    let note = '';
    if (lf && lf.expected > 0) {
      note = lf.ok ? `<p class="ok">✓ The site's own total is now ${money(lf.after)}.</p>`
        : `<p class="warn">The site's total didn't drop as expected. Check the page before you pay.</p>`;
    } else if (p.lateFees.length) {
      note = `<p>Includes ${p.lateFees.map((f) => `${money(f.amount)} ${esc(f.label.toLowerCase())}`).join(' + ')} this site adds later.</p>`;
    }
    const save = p.pending > 0 ? p.pending : 0;
    return `
      ${changeHTML()}
      <div class="hero ${cls}">
        <div class="pline small"><span>Advertised</span><b>${money(p.advertised)}</b></div>
        ${p.siteTotal != null ? `<div class="pline pay"><span>${fixedNow ? 'You pay now' : "You'll pay"}</span><b>${money(p.siteTotal)}</b></div>` : ''}
        ${!fixedNow && p.honest != null && p.honest !== p.siteTotal ? `<div class="pline honest"><span>Honest price</span><b>${money(p.honest)}</b></div>` : ''}
        ${fixedNow ? `<div class="pline honest"><span>You saved</span><b>${money(p.saved)}</b></div>` : ''}
        ${note}
        ${DPB.state.readOnly ? '' : `
        <div class="fixrow">
          <button class="primary" data-fix ${sel.length && !ui.busy ? '' : 'disabled'}>${ui.busy ? 'Fixing…' : save ? `Fix it · save ${money(save)}` : sel.length ? 'Fix it' : DPB.state.priceAlert ? 'No automatic fix' : 'Nothing to fix'}</button>
          <button class="link" data-undo ${DPB.fixer.canUndo() && !ui.busy ? '' : 'disabled'}>Undo</button>
        </div>`}
      </div>
      ${breakdownHTML(p)}`;
  }

  // ---------------------------------------------------------------------------
  // What you're paying for: every line of the site's price summary, with who added it
  // ---------------------------------------------------------------------------

  const FEE_LINE_RE = /\b(fee|fees|charge|charges|surcharge|tax|taxes|gst|levy)\b/i;
  const FARE_LINE_RE = /\b(base fare|fare|ticket|airfare)\b/i;
  let lastLines = null; // key → { label, amount } at the last render, to spot what just changed
  let lastChange = null; // { at, items: [{ label, delta }], total }

  function summaryLines() {
    const snap = DPB.state.snapshot || {};
    return snap.summary ? snap.summary.lines.filter((l) => l.label && typeof l.amount === 'number' && l.amount !== 0) : [];
  }

  // Why a line is there, in a few words: chosen by you, pre-selected by the site, a fee, a discount.
  function lineTag(l) {
    const s = DPB.state.session;
    const item = l.item || (s.items || {})[l.key];
    if (l.amount < 0) return { text: 'discount', cls: 'good' };
    if (FARE_LINE_RE.test(l.label) && !FEE_LINE_RE.test(l.label)) return { text: 'fare', cls: '' };
    if (item && item.origin === 'user') return { text: 'you added', cls: '' };
    if (item && item.origin === 'site') return { text: 'pre-selected by the site', cls: 'bad' };
    if (FEE_LINE_RE.test(l.label) || (item && item.compulsory)) {
      const steps = s.steps || [];
      const late = item && item.firstStep > 0 && steps[item.firstStep] ? ` · first shown at ${steps[item.firstStep].name}` : '';
      return { text: 'fee' + late, cls: late ? 'warn' : '' };
    }
    return { text: 'extra', cls: '' };
  }

  function breakdownHTML(p) {
    const lines = summaryLines();
    if (!lines.length) return '';
    const s = DPB.state.session;
    const rows = lines.map((l) => {
      const tag = lineTag(l);
      const item = l.item || (s.items || {})[l.key] || {};
      // Extras can be taken off (fares, discounts and compulsory fees can't).
      const removable = l.amount > 0 && !DPB.state.readOnly && !/^(fare|fee|discount)/.test(tag.text);
      const where = item.via ? `<small>added with "${esc(item.via.text)}"${item.via.section ? ` in ${esc(item.via.section)}` : ''}</small>` : '';
      return `<li class="line" data-line="${esc(l.key)}" title="Show where it is on the page">
        <span>${esc(l.label)}<small class="${tag.cls}">${esc(tag.text)}</small>${where}</span>
        <span class="amt"><b>${money(l.amount)}</b>${removable ? `<button class="link rm" data-remove="${esc(l.key)}" ${ui.busy ? 'disabled' : ''}>Remove</button>` : ''}</span></li>`;
    });
    const added = p.advertised != null && p.siteTotal != null ? p.siteTotal - p.advertised : null;
    return `<h3><span>What you're paying for</span>${added ? `<span>${added > 0 ? '+' : '−'}${money(Math.abs(added))} on the fare</span>` : ''}</h3>
      <ul class="bk">${rows.join('')}<li class="tot"><span>Total on this page</span><b>${money(p.siteTotal)}</b></li></ul>`;
  }

  // "Just now: + ₹299 Travel insurance": what changed the total since the last time the page was read.
  function trackChange() {
    const snap = DPB.state.snapshot || {};
    const lines = summaryLines();
    if (!lines.length) {
      lastLines = null;
      return;
    }
    const now = new Map(lines.map((l) => [l.key, { label: l.label, amount: l.amount }]));
    if (lastLines) {
      const items = [];
      for (const [k, l] of now) {
        const before = lastLines.get(k);
        if (!before) items.push({ label: l.label, delta: l.amount });
        else if (before.amount !== l.amount) items.push({ label: l.label, delta: l.amount - before.amount });
      }
      for (const [k, l] of lastLines) if (!now.has(k)) items.push({ label: l.label, delta: -l.amount });
      if (items.length) lastChange = { at: Date.now(), items, total: snap.total };
    }
    lastLines = now;
  }

  function changeHTML() {
    if (!lastChange || Date.now() - lastChange.at > 20000) return '';
    const parts = lastChange.items.map((i) => `<b class="${i.delta > 0 ? 'up' : 'down'}">${i.delta > 0 ? '+' : '−'} ${money(Math.abs(i.delta))}</b> ${esc(i.label)}`);
    return `<p class="change">Just changed: ${parts.join(', ')}${lastChange.total != null ? ` → total ${money(lastChange.total)}` : ''}</p>`;
  }

  function checkoutReviewHTML(snap) {
    const alert = DPB.state.priceAlert;
    const options = DPB.ai.reviewOptions(snap);
    const review = ui.wordingReview;
    const result = review && review.step === snap.step && options.some((o) => o.text === review.text)
      ? review : null;
    const notice = alert
      ? `<p class="msg alert"><b>Unexplained increase</b><br>The total went from ${money(alert.before)} to ${money(alert.after)}.
         Visible price lines leave ${money(alert.unexplained)} of that increase unexplained.
         <button class="link" data-price-report>Download price report</button></p>`
      : '';
    if (!options.length || !ui.reviewOpen) {
      return notice + (options.length ? '<button class="ghost" data-review-toggle>Review checkout wording</button>' : '');
    }
    return `${notice}<section class="tools wording-review">
      <button class="ghost" data-review-toggle>Close wording review</button>
      <label>Visible offer wording
        <select data-review-choice>${options.map(({ text }) => `<option value="${esc(text)}"${text === ui.reviewChoice ? ' selected' : ''}>${esc(text)}</option>`).join('')}</select>
      </label>
      <p>Send this label and the checkout stage for analysis.</p>
      <button class="ghost" data-review-wording ${ui.reviewBusy ? 'disabled' : ''}>${ui.reviewBusy ? 'Checking…' : 'Check wording'}</button>
      ${result ? `<p class="msg">${esc(result.message)}${result.evidence ? `<br>On the page: “${esc(result.evidence)}”` : ''}</p>` : ''}
    </section>`;
  }

  O.render = function () {
    if (!panel) return;
    const s = DPB.state.session;
    const snap = DPB.state.snapshot || {};
    const cur = current();
    const old = earlier();
    const all = cur.concat(old).filter((f) => f.status !== 'checking');
    // An unexplained increase costs the shopper money, so it counts like a confirmed priced trick.
    const alert = DPB.state.priceAlert;
    const fairness = DPB.fairness(alert ? all.concat({ confidence: 'high', cost: alert.unexplained }) : all);
    trackChange();
    const p = prices();
    const sel = O.selectedFixes();
    const lf = DPB.state.lastFix;
    const scroll = panel.querySelector('.body') ? panel.querySelector('.body').scrollTop : 0;
    const open = all.filter((f) => !isFixed(f) && f.status !== 'fixed').length;

    root.querySelector('.bubble').innerHTML = `Dark Pattern Buster <span>${open}</span>`;
    const engine = DPB.ai.engine === 'claude-api' || DPB.ai.engine === 'bedrock' ? 'Claude' : DPB.ai.engine === 'local-fallback' ? 'local fallback' : DPB.ai.engine === 'offline' ? 'offline' : null;

    const html = `
      <header>
        <div class="logo">DPB</div>
        <div class="title"><b>Dark Pattern Buster</b><small>${esc(s.site)} · ${esc(snap.step || '')}</small></div>
        <div class="score ${fairness < 50 ? 'low' : ''}" title="Fairness Score: fewer and cheaper tricks score higher">${fairness}/100 fair</div>
        <button class="icon" data-collapse title="Minimise">–</button>
      </header>
      <div class="body">
        ${DPB.state.readOnly ? '<p class="msg" style="color:#1e3a8a"><b>Read-only check:</b> nothing on this page will be changed.</p>' : ''}
        ${ui.message ? `<p class="msg">${esc(ui.message)}</p>` : ''}
        ${heroHTML(p, lf, sel)}
        ${checkoutReviewHTML(snap)}

        <h3><span>Tricks on this page (${cur.length})</span></h3>
        ${cur.length ? `<ul>${cur.map((f, i) => findingHTML(f, i + 1, true)).join('')}</ul>` : '<p class="empty">None found on this page.</p>'}

        ${old.length ? `
          <h3><span>Earlier steps (${old.length})</span><button class="link" data-earlier style="padding:0;font-size:12px">${ui.earlier ? 'Hide' : 'Show'}</button></h3>
          ${ui.earlier ? `<ul>${old.map((f, i) => findingHTML(f, cur.length + i + 1, false)).join('')}</ul>` : ''}` : ''}

        <div class="tools">
          <button class="ghost" data-speak>🔊 Read aloud</button>
          <span class="seg">
            <button class="ghost" data-lang="en" aria-pressed="${DPB.state.lang === 'en'}">EN</button>
            <button class="ghost" data-lang="hi" aria-pressed="${DPB.state.lang === 'hi'}">हिंदी</button>
          </span>
          <button class="ghost" data-complaint aria-pressed="${ui.complaint}">Complaint</button>
        </div>
        ${ui.complaint ? complaintHTML() : ''}
      </div>
      <footer><b>Never pays for you.</b>${engine ? ` AI check: ${esc(engine)}.` : ''}${!P.isExtension ? ' Preview mode.' : ''}</footer>`;

    if (html !== lastHtml) {
      lastHtml = html;
      panel.innerHTML = html;
      const body = panel.querySelector('.body');
      if (body) body.scrollTop = scroll;
    }
    renderMarkers(cur);
    renderForecastTags();
  };

  // ---------------------------------------------------------------------------
  // Twin shopper: what a brand-new visitor and a phone pay for the same flight (backend, fresh browsers).
  function twinHTML(card) {
    const t = card.twins;
    if (!t) return '';
    const la = DPB.lookahead && DPB.lookahead.state;
    const f = la && la.flights.find((x) => x.id === card.flightId);
    const name = esc((f && f.label) || 'this flight');
    if (t.status === 'running') {
      const done = (t.twins || []).filter((x) => x.status !== 'running').length;
      return `<div class="twinblock"><div class="pline"><span>Twin shopper: ${name}</span></div>
        <p>Checking what a brand-new visitor pays, in separate fresh browsers (not your tabs)… ${done}/${(t.twins || []).length || 2} done.</p></div>`;
    }
    if (t.status === 'failed') return `<div class="twinblock"><p class="warn">Twin shopper: ${esc(t.reason || 'could not run.')}</p></div>`;
    if (t.status !== 'done') return '';
    // Each twin is compared where both got to: the payment page, or an earlier step both recorded.
    const compared = (t.twins || []).filter((x) => x.compared != null);
    const you = compared.length ? compared[0].you_compared : t.you_honest != null ? t.you_honest : card.honest;
    const rows = [`<li class="you ${t.verdict === 'more' || t.verdict === 'less' ? t.verdict : ''}"><span>You</span><b>${money(you)}</b></li>`].concat((t.twins || []).map((x) =>
      `<li><span>${esc(x.label)}</span><b>${x.compared != null ? money(x.compared) : '—'}</b></li>`));
    const where = t.compared_at === 'payment' || !t.compared_at
      ? 'The price at the payment page for the flight itself, leaving out extras the site pre-ticked.'
      : `Compared at the ${esc(String(t.compared_at).toLowerCase())}: the fare and fees before any seats or extras. A twin has no traveller details, so it stops there.`;
    const byLabel = new Map(); // "Base fare" → { you, twins: ["laptop ₹4,999", "phone ₹5,249"] }
    for (const x of t.twins || []) {
      for (const d of x.line_diffs || []) {
        const row = byLabel.get(d.label) || { you: d.you, twins: [] };
        row.twins.push(`${esc(x.label.replace(/^A new visitor on an? /, ''))} ${money(d.twin)}`);
        byLabel.set(d.label, row);
      }
    }
    const lineDiffs = Array.from(byLabel, ([label, r]) => `${esc(label)} is ${money(r.you)} for you, ${r.twins.join(', ')}`);
    const failed = (t.twins || []).filter((x) => x.compared == null);
    let head = '';
    if (t.verdict === 'more') head = `<p class="warn">You're being charged ${money(t.gap)} more than a new visitor for ${name}. This site seems to price you personally (your cookies, history or device).</p>`;
    else if (t.verdict === 'less') head = `<p class="ok">You pay ${money(t.gap)} less than a new visitor for ${name}. No sign you're being charged extra.</p>`;
    else if (t.verdict === 'same') head = `<p class="ok">A new visitor pays the same for ${name}. No personal pricing found.</p>`;
    else head = `<p class="warn">The twin shopper couldn't get a price to compare for ${name}.</p>`;
    const nv = DPB.lookahead && DPB.lookahead.newVisitorPrice ? DPB.lookahead.newVisitorPrice(card.flightId) : null;
    const fresh = nv && !DPB.state.readOnly
      ? `<button class="twinbtn" data-fresh="${esc(card.flightId)}">Book at ${money(nv.price)} as a new visitor</button>
        <p>Opens this search in a private window, where the site can't see your cookies or history. Pick ${name} there${
          nv.at === 'payment' ? '' : ' and check the fare matches'}. Don't search it again and again: that can make you a returning visitor there too.</p>`
      : '';
    return `<div class="twinblock"><div class="pline"><span>Twin shopper: ${name}</span></div>${head}<ul class="twins">${rows.join('')}</ul>
      <p>${where}</p>
      ${lineDiffs.length ? `<p>What differs: ${lineDiffs.slice(0, 3).join('; ')}.</p>` : ''}
      ${failed.length ? `<p>${failed.map((x) => `${esc(x.label)}: ${esc(x.reason || x.status)}`).join(' ')}</p>` : ''}${fresh}</div>`;
  }

  // One line of delay data for a flight's card, or null.
  // This exact flight's recent history (never an airline average). The tooltip lists each day.
  function delayChip(d) {
    if (!d) return null;
    const days = (d.history || []).map((h) => {
      const day = new Date(h.date + 'T12:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
      return `${day}: ${h.delay_min == null ? 'not seen' : h.delay_min <= 0 ? 'on time' : h.delay_min + ' min late'}`;
    }).join('\n');
    if (d.source === 'none') {
      return d.reason === 'few_samples' ? { text: `Seen on ${d.samples} of ${(d.history || []).length} days: not enough history`, muted: true,
        title: d.label + (days ? '\n\n' + days : '') } : null;
    }
    const late = d.avg_delay_min >= 15;
    const head = d.avg_delay_min >= 5 ? `~${d.avg_delay_min} min late on average` : 'Usually on time';
    const text = `${head} · on time ${d.on_time_pct}% · last ${d.days} days` + (d.source === 'demo' ? ' (demo)' : '');
    return { text, late, title: d.label + '\n\n' + days };
  }

  // Why no flight shows delay history, once in the panel (no OpenSky login, quota, network).
  function delayNote(la) {
    const all = Object.values((la && la.delays) || {});
    if (!all.length || all.some((d) => d.source !== 'none')) return '';
    const d = all.find((x) => ['needs_login', 'quota', 'error'].includes(x.reason));
    return d ? `<p>⏱ No delay history for these flights: ${esc(d.label)}</p>` : '';
  }

  // Price forecast on listing pages: the real price at checkout, before you pick
  // ---------------------------------------------------------------------------

  // One spot per result card, under its price: the real-price tag (if known) and a "Real price?" button
  // (if the look-ahead can check this flight). Tapping the button checks only that flight.
  // Spots are kept between renders and updated in place: pages with a ticking timer re-render every
  // second, and a button rebuilt between mouse-down and mouse-up would lose the click.
  function renderForecastTags() {
    const snap = DPB.state.snapshot || {};
    const fc = DPB.state.forecast;
    const la = DPB.lookahead && DPB.lookahead.state;

    const items = [];
    const itemFor = (el, priceEl) => {
      let item = items.find((it) => it.el === el || it.el.contains(priceEl) || el.contains(it.priceEl));
      if (!item) items.push((item = { el, priceEl }));
      return item;
    };
    if (!snap.summary) {
      for (const card of fc && fc.cards ? fc.cards : []) {
        if (card.priceEl && card.priceEl.isConnected && card.el) itemFor(card.el, card.priceEl).card = card;
      }
      const live = la && !DPB.state.readOnly && DPB.lookahead.liveCards ? DPB.lookahead.liveCards() : [];
      for (const f of live) {
        const r = la.results[f.id];
        if (r && r.status === 'ok' && location.hostname !== 'flight.yatra.com') continue; // its tag already shows the real price
        if (f.priceEl && f.priceEl.isConnected && f.el) itemFor(f.el, f.priceEl).flight = f;
      }
    }

    const keyOf = (item) => (item.flight ? 'f:' + item.flight.id : item.el);
    const keep = new Set(items.map(keyOf));
    forecastTags = forecastTags.filter((spot) => {
      if (keep.has(spot.key) && spot.wrap.isConnected) return true;
      spot.wrap.remove();
      return false;
    });

    for (const item of items) {
      const key = keyOf(item);
      let spot = forecastTags.find((t) => t.key === key);
      if (!spot) {
        spot = { key, wrap: document.createElement('div'), btn: null, tag: null, go: null, fresh: null, delay: null };
        spot.wrap.className = 'fwrap';
        layer.append(spot.wrap);
        forecastTags.push(spot);
      }
      spot.item = item;

      if (item.flight && !spot.btn) {
        spot.btn = document.createElement('button');
        spot.btn.className = 'fbtn';
        spot.btn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (spot.item.flight) DPB.lookahead.start(spot.item.flight.id);
        });
        spot.wrap.prepend(spot.btn);
      } else if (!item.flight && spot.btn) {
        spot.btn.remove();
        spot.btn = null;
      }
      if (spot.btn) {
        const f = item.flight;
        const r = la.results[f.id];
        const checking = la.current === f.id;
        const label = checking ? 'Checking…' : r ? 'Try again' : 'Real price?';
        if (spot.btn.textContent !== label) spot.btn.textContent = label;
        spot.btn.hidden = r?.status === 'ok';
        spot.btn.disabled = checking || la.status !== 'ready';
        spot.btn.title = checking ? '' : r && r.reason ? r.reason
          : 'Take only this flight up to the payment page in a background tab and read the final price. Never pays.';
      }

      const canCompare = item.flight?.groupKey && location.hostname === 'flight.yatra.com' && inIncognito() === false;
      if (canCompare && !spot.group) {
        spot.group = document.createElement('button');
        spot.group.className = 'fbtn';
        spot.group.textContent = 'Compare group price';
        spot.group.addEventListener('click', async (e) => {
          e.preventDefault();
          e.stopPropagation();
          const res = await DPB.lookahead.openGroupQuote(spot.item.flight?.id);
          if (res?.error) { flash(res.error); O.render(); }
        });
        spot.wrap.append(spot.group);
      } else if (!canCompare && spot.group) {
        spot.group.remove();
        spot.group = null;
      }

      if (item.card && !spot.tag) {
        spot.tag = document.createElement('div');
        spot.tag.className = 'ftag';
        spot.tag.tabIndex = 0; // keyboard users get the breakdown on focus too
        const open = () => spot.item.card && showBreakup(spot.tag, spot.item.card);
        spot.tag.addEventListener('mouseenter', open);
        spot.tag.addEventListener('focus', open);
        spot.tag.addEventListener('mouseleave', hideBreakup);
        spot.tag.addEventListener('blur', hideBreakup);
        spot.wrap.append(spot.tag);
      } else if (!item.card && spot.tag) {
        spot.tag.remove();
        spot.tag = null;
      }
      if (spot.tag) {
        const card = item.card;
        const fee = card.honest - card.advertised;
        const t = card.twins;
        let twin = '';
        if (t && t.status === 'running') twin = '<span class="twin">Checking what a new visitor pays…</span>';
        else if (t && t.status === 'done' && t.verdict === 'more') {
          twin = t.compared_at === 'payment'
            ? `<span class="twin bad">A new visitor pays ${money(card.honest - t.gap)} (you +${money(t.gap)})</span>`
            : `<span class="twin bad">A new visitor's fare is ${money(t.gap)} lower</span>`;
        }
        // "less" means the user pays less than a new visitor (the twin pays more), not the other way round.
        else if (t && t.status === 'done' && t.verdict === 'less') {
          twin = t.compared_at === 'payment'
            ? `<span class="twin good">You pay ${money(t.gap)} less than a new visitor ✓</span>`
            : `<span class="twin good">Your fare is ${money(t.gap)} lower than a new visitor's ✓</span>`;
        }
        else if (t && t.status === 'done' && t.verdict === 'same') twin = '<span class="twin good">A new visitor pays the same ✓</span>';
        const html = `Real price <b>${money(card.honest)}</b>${fee > 0 ? ` <small>incl. ${money(fee)} fee</small>` : ''}${twin}`;
        if (spot.tag.innerHTML !== html) spot.tag.innerHTML = html;
        if (tip && tip.owner === spot.tag) showBreakup(spot.tag, card); // keep an open breakdown up to date
      }

      // How late this flight usually is (from the backend; no tab opens for it).
      const flightId = item.flight ? item.flight.id : item.card ? item.card.flightId : null;
      const chip = flightId && la && la.delays ? delayChip(la.delays[flightId]) : null;
      if (chip && !spot.delay) {
        spot.delay = document.createElement('div');
        spot.wrap.prepend(spot.delay);
      } else if (!chip && spot.delay) {
        spot.delay.remove();
        spot.delay = null;
      }
      if (spot.delay) {
        spot.delay.className = 'fdelay' + (chip.late ? ' late' : '') + (chip.muted ? ' muted' : '');
        if (spot.delay.textContent !== '⏱ ' + chip.text) spot.delay.textContent = '⏱ ' + chip.text;
        spot.delay.title = chip.title || '';
      }

      // "Continue": switch to the payment page the look-ahead reached for this flight, details filled in.
      const canContinue = !!(item.card && item.card.held && item.card.flightId && !DPB.state.readOnly);
      if (canContinue && !spot.go) {
        spot.go = document.createElement('button');
        spot.go.className = 'fbtn go';
        spot.go.textContent = 'Continue ›';
        spot.go.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (spot.item.card) DPB.lookahead.continue(spot.item.card.flightId);
        });
        spot.wrap.append(spot.go);
      } else if (!canContinue && spot.go) {
        spot.go.remove();
        spot.go = null;
      }
      if (spot.go) {
        const card = item.card;
        const picked = (card.picked || []).map((l) => `${l.label} ${money(l.amount)}`).join(', ');
        spot.go.title = `Go to the payment page I reached for this flight, with your details filled in. It shows ${money(card.checkout)}` +
          (picked ? `, including ${picked} that the site pre-selected. Remove those there before you pay.` : '.');
      }

      // "As a new visitor": the laptop twin paid less, so offer the same search in a private window.
      const nv = item.card && !DPB.state.readOnly && DPB.lookahead && DPB.lookahead.newVisitorPrice
        ? DPB.lookahead.newVisitorPrice(item.card.flightId) : null;
      if (nv && !spot.fresh) {
        spot.fresh = document.createElement('button');
        spot.fresh.className = 'fbtn fresh';
        spot.fresh.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (spot.item.card) openAsNewVisitor(spot.item.card.flightId);
        });
        spot.wrap.append(spot.fresh);
      } else if (!nv && spot.fresh) {
        spot.fresh.remove();
        spot.fresh = null;
      }
      if (spot.fresh) {
        const label = `${money(nv.price)} as new visitor ›`;
        if (spot.fresh.textContent !== label) spot.fresh.textContent = label;
        spot.fresh.title = `A brand-new visitor on a laptop was quoted ${money(nv.price)} for this flight (you: ${money(nv.you)}). ` +
          'Opens this search in a private window, where the site can\'t see your cookies or history.';
      }
      if (spot.go) spot.go.textContent = nv ? `Continue at ${money(item.card.honest)} ›` : 'Continue ›';
    }
    positionForecastTags();
  }

  // The price breakup for one checked flight, shown while hovering its real-price tag: every line the
  // payment page listed, what the site pre-ticked, discounts, and the price without those extras.
  let tip = null; // { el, owner }

  function breakupHTML(card) {
    const la = DPB.lookahead && DPB.lookahead.state;
    const f = la && la.flights.find((x) => x.id === card.flightId);
    // Rewards ("Earn ₹250 eCash", cashback, points) and "you save" notes aren't charges: leave them out,
    // including a piece of one split over two lines with the same amount.
    const REWARD_RE = /\b(earn(s|ed)?|e-?cash|cash ?back|rewards?|points?|miles|coins?|you (will )?save|saves?|savings?)\b/i;
    const all = card.lines || [];
    const isReward = (l, i) => REWARD_RE.test(l.label) ||
      [all[i - 1], all[i + 1]].some((n) => n && REWARD_RE.test(n.label) && n.amount === l.amount);
    const rows = all.filter((l, i) => !isReward(l, i)).map((l) => {
      const note = l.amount < 0 ? '<small class="good">discount</small>'
        : l.preselected ? `<small class="bad">pre-ticked by the site · you can remove it${/in flight price/i.test(l.label) ? ' · already inside the flight price above' : ''}</small>`
          : /\b(fee|fees|charge|surcharge|tax|taxes|gst|levy)\b/i.test(l.label) ? '<small>fee</small>' : '';
      return `<li><span>${esc(l.label)}${note}</span><b>${money(l.amount)}</b></li>`;
    });
    const extra = card.checkout - card.honest;
    const over = card.honest - card.advertised;
    return `<div class="tip-head"><b>Price breakup</b><span>${esc((f && f.label) || card.flightId)}</span></div>
      <ul>${rows.join('') || '<li><span>The payment page listed no separate lines.</span></li>'}
        <li class="sum"><span>Total at the payment page</span><b>${money(card.checkout)}</b></li>
        ${extra > 0 ? `<li class="good"><span>Without the pre-ticked extras</span><b>${money(card.honest)}</b></li>` : ''}</ul>
      <p>Advertised ${money(card.advertised)}${over > 0 ? `, so <b>${money(over)}</b> more than advertised even without extras` : over < 0 ? `, so ${money(-over)} less` : ', the same'}.</p>
      <p class="muted">Read from ${esc(card.reachedStep ? `the ${card.reachedStep.toLowerCase()} page` : 'the payment page')} the look-ahead reached. Nothing was paid.</p>`;
  }

  function showBreakup(owner, card) {
    if (!tip) {
      tip = { el: document.createElement('div'), owner: null };
      tip.el.className = 'tip';
      tip.el.setAttribute('role', 'tooltip');
      layer.append(tip.el);
    }
    tip.owner = owner;
    tip.card = card;
    const html = breakupHTML(card);
    if (tip.el.innerHTML !== html) tip.el.innerHTML = html;
    tip.el.hidden = false;
    // Under the tag, or above it if there's no room; never off the side of the screen.
    const r = owner.getBoundingClientRect();
    const w = tip.el.offsetWidth || 300;
    const h = tip.el.offsetHeight || 200;
    const left = Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8);
    const top = r.bottom + 8 + h < window.innerHeight ? r.bottom + 8 : Math.max(8, r.top - h - 8);
    Object.assign(tip.el.style, { left: left + 'px', top: top + 'px' });
  }

  function hideBreakup() {
    if (tip) {
      tip.el.hidden = true;
      tip.owner = null;
    }
  }

  function positionForecastTags() {
    for (const { item, wrap } of forecastTags) {
      if (!item.priceEl.isConnected) continue;
      // Under the result's price, in the card's lower edge, so it never covers times or the card's own button.
      const p = item.priceEl.getBoundingClientRect();
      const c = item.el.getBoundingClientRect();
      const w = wrap.offsetWidth || 200;
      Object.assign(wrap.style, { left: Math.max(8, p.right - w) + 'px', top: c.bottom - 11 + 'px' });
    }
    // An open price breakup follows its tag, and closes if the tag is gone.
    if (tip && tip.owner) {
      if (tip.owner.isConnected) showBreakup(tip.owner, tip.card);
      else hideBreakup();
    }
  }

  // ---------------------------------------------------------------------------
  // Highlights next to each trick
  // ---------------------------------------------------------------------------

  function renderMarkers(cur) {
    const keep = new Set();
    cur.forEach((f, i) => {
      const anchor = f.anchor;
      if (!anchor || !anchor.isConnected) return;
      keep.add(f.id);
      let m = markers.get(f.id);
      if (!m) {
        m = { box: document.createElement('div'), badge: document.createElement('div'), tag: null, proxy: null, f };
        m.box.className = 'box';
        m.badge.className = 'badge';
        layer.append(m.box, m.badge);
        markers.set(f.id, m);
      }
      m.f = f;
      const fixed = isFixed(f);
      const state = fixed ? 'fixed' : f.confidence === 'high' ? 'high' : 'medium';
      m.box.className = 'box ' + state;
      m.badge.className = 'badge ' + state;
      m.badge.textContent = fixed ? '✓' : String(i + 1);
      m.box.style.display = f.status === 'checking' ? 'none' : '';
      m.badge.style.display = f.status === 'checking' ? 'none' : '';

      const tagText = fixed && f.fix ? (f.fix.kind === 'chip' ? f.fix.text : f.fix.kind === 'setCheckbox' ? f.fix.chip : null) : null;
      if (tagText && !m.tag) {
        m.tag = document.createElement('div');
        m.tag.className = 'tag';
        layer.append(m.tag);
      }
      if (m.tag) {
        m.tag.textContent = tagText || '';
        m.tag.style.display = tagText ? '' : 'none';
      }

      const wantProxy = fixed && f.fix && f.fix.kind === 'proxy';
      if (wantProxy && !m.proxy) {
        m.proxy = document.createElement('button');
        m.proxy.className = 'proxy';
        m.proxy.innerHTML = `${esc(f.fix.text)}<small>made clear by Dark Pattern Buster</small>`;
        m.proxy.addEventListener('click', () => { if (m.f.fix.el && m.f.fix.el.isConnected) m.f.fix.el.click(); });
        layer.append(m.proxy);
      }
      if (m.proxy && !wantProxy) {
        m.proxy.remove();
        m.proxy = null;
      }
    });
    for (const [id, m] of markers) {
      if (keep.has(id)) continue;
      [m.box, m.badge, m.tag, m.proxy].forEach((el) => el && el.remove());
      markers.delete(id);
    }
    positionMarkers();
  }

  function positionMarkers() {
    positionForecastTags();
    for (const m of markers.values()) {
      const a = m.f.anchor;
      if (!a || !a.isConnected) continue;
      const r = a.getBoundingClientRect();
      const pad = 3;
      Object.assign(m.box.style, { left: r.left - pad + 'px', top: r.top - pad + 'px', width: r.width + pad * 2 + 'px', height: r.height + pad * 2 + 'px' });
      Object.assign(m.badge.style, { left: r.left - pad - 10 + 'px', top: r.top - pad - 10 + 'px' });
      if (m.tag) Object.assign(m.tag.style, { left: r.right + 8 + 'px', top: r.top + r.height / 2 - 11 + 'px' });
      if (m.proxy) {
        const fx = m.f.fix;
        const h = Math.max(36, Math.min(fx.height || 40, 60));
        const w = fx.width ? Math.max(120, Math.min(fx.width, 260)) : null;
        Object.assign(m.proxy.style, { left: r.right + 10 + 'px', top: r.top + r.height / 2 - h / 2 + 'px', height: h + 'px', width: w ? w + 'px' : 'auto' });
      }
    }
  }

  function focusFinding(id) {
    const f = DPB.state.findings.find((x) => x.id === id);
    if (!f || !f.anchor || !f.anchor.isConnected) return;
    f.anchor.scrollIntoView({ behavior: 'smooth', block: 'center' });
    const m = markers.get(id);
    if (m) {
      m.box.animate([{ boxShadow: '0 0 0 0 rgba(225,29,72,.6)' }, { boxShadow: '0 0 0 12px rgba(225,29,72,0)' }], { duration: 900, iterations: 2 });
    }
  }

  // ---------------------------------------------------------------------------
  // Voice (ElevenLabs through the backend; the browser's own voice as a fallback)
  // ---------------------------------------------------------------------------

  function voiceText(lang) {
    const s = DPB.state.session;
    const snap = DPB.state.snapshot || {};
    const cur = current().filter((f) => f.status !== 'checking' && !isFixed(f));
    const extra = cur.reduce((sum, f) => sum + (f.confidence === 'high' ? f.cost || 0 : 0), 0);
    const lf = DPB.state.lastFix;
    const n = cur.length;
    if (lang === 'hi') {
      if (lf && lf.ok && lf.expected > 0) return `ठीक कर दिया। आपने ${s.saved} रुपये बचाए। अब कुल ${snap.total} रुपये है।`;
      if (!n) return 'इस पेज पर कोई चाल नहीं मिली।';
      return `सावधान! इस पेज पर ${n === 1 ? 'एक चाल मिली' : `${n} चालें मिलीं`}${extra ? `, जिनसे आपसे ${extra} रुपये ज़्यादा लिए जा रहे हैं` : ''}। इन्हें हटाने के लिए "Fix it" दबाएँ।`;
    }
    if (lf && lf.ok && lf.expected > 0) return `Fixed. You saved ${s.saved} rupees. Your total is now ${snap.total} rupees.`;
    if (!n) return 'No tricks found on this page.';
    return `Careful. I found ${n} ${n === 1 ? 'trick' : 'tricks'} on this page${extra ? `, adding ${extra} rupees you didn't choose` : ''}. ${cur[0].title}. Tap Fix it to undo them.`;
  }

  function browserVoice(text, lang) {
    if (!('speechSynthesis' in window)) return false;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === 'hi' ? 'hi-IN' : 'en-IN';
    const voice = speechSynthesis.getVoices().find((v) => v.lang === u.lang) || speechSynthesis.getVoices().find((v) => v.lang.startsWith(lang));
    if (voice) u.voice = voice;
    speechSynthesis.cancel();
    speechSynthesis.speak(u);
    return true;
  }

  async function speak() {
    const lang = DPB.state.lang;
    const text = voiceText(lang);
    flash('Speaking…');
    const res = await P.backend('/speak', { body: { text, lang }, audio: true, timeout: 15000 });
    if (res && res.audio) {
      try {
        await new Audio(`data:${res.type};base64,${res.audio}`).play();
        flash('Voice: ElevenLabs');
        return;
      } catch (e) { /* the page blocks audio: fall back below */ }
    }
    flash(browserVoice(text, lang) ? "Voice: your browser's voice (ElevenLabs not set up)" : 'Voice is not available here');
  }

  // ---------------------------------------------------------------------------
  // Complaint draft for the National Consumer Helpline (1915)
  // ---------------------------------------------------------------------------

  function allFindings() {
    const s = DPB.state.session;
    const byId = {};
    Object.values(s.findings).forEach((f) => { byId[f.id] = f; });
    DPB.state.findings.filter((f) => f.status !== 'checking').forEach((f) => { byId[f.id] = f; });
    return Object.values(byId).filter((f) => f.confidence === 'high');
  }

  function complaintLine(f) {
    const pat = DPB.PATTERNS[f.pattern];
    const head = `${pat.name} (CCPA dark pattern #${pat.no}): `;
    const label = f.itemLabel || '';
    switch (f.pattern) {
      case 'basket_sneaking': return head + `${label || 'An add-on'} (${U.rupee(f.cost)}) was added to my order without my consent.`;
      case 'drip_pricing': return head + `a ${U.rupee(f.cost)} ${label.toLowerCase() || 'charge'} appeared for the first time at the payment step.`;
      case 'confirm_shaming': return head + `the option to decline was worded to shame me: "${f.quote || ''}".`;
      case 'trick_question': return head + `a checkbox used confusing double-negative wording: "${f.quote || ''}".`;
      case 'interface_interference': return head + 'the option to skip extras was made tiny and hard to see.';
      case 'false_urgency': return head + f.title.replace(/:.*/, '') + '. ' + f.explain;
      default: return head + f.title + '.';
    }
  }

  function complaintText() {
    const s = DPB.state.session;
    const date = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
    const found = allFindings();
    const intro = `On ${date} I was buying on ${s.site}.` +
      (s.advertised ? ` The advertised price was ${U.rupee(s.advertised.amount)}` : '') +
      (s.advertised && s.maxTotal ? `, but the checkout asked for ${U.rupee(s.maxTotal)} before payment.` : '.');
    return [
      'To: National Consumer Helpline (1915), consumerhelpline.gov.in',
      `Subject: Dark patterns on the ${s.site} checkout, ${date}`,
      '',
      intro,
      '',
      'What I found, matched to the Guidelines for Prevention and Regulation of Dark Patterns, 2023:',
      ...(found.length ? found.map((f, i) => `${i + 1}. ${complaintLine(f)}`) : ['(no confirmed findings yet)']),
      '',
      s.saved ? `After I removed the extras I never chose, the site's own total dropped by ${U.rupee(s.saved)}.` : null,
      'Evidence: the attached price ledger lists every price line, the step it first appeared on, and whether I chose it.',
      '',
      'I request that the CCPA look into these practices.',
      '',
      '(Drafted with Dark Pattern Buster. Please check every detail before you submit.)'
    ].filter((l) => l !== null).join('\n');
  }

  function complaintHTML() {
    return `
      <section class="complaint">
        <h3>Complaint draft</h3>
        <textarea readonly>${esc(complaintText())}</textarea>
        <div class="tools">
          <button class="ghost" data-copy>Copy text</button>
          <button class="ghost" data-evidence>Save evidence</button>
          <a href="https://consumerhelpline.gov.in" target="_blank" rel="noopener">Open helpline ↗</a>
        </div>
      </section>`;
  }

  function download(name, href) {
    const a = document.createElement('a');
    a.href = href;
    a.download = name;
    root.appendChild(a);
    a.click();
    a.remove();
  }

  async function saveEvidence() {
    const s = DPB.state.session;
    const ledger = {
      note: 'Anonymised price ledger from Dark Pattern Buster. No payment or personal details.',
      site: s.site,
      started_at: new Date(s.startedAt).toISOString(),
      advertised: s.advertised ? s.advertised.amount : null,
      highest_total_seen: s.maxTotal,
      saved_after_fixes: s.saved,
      steps: s.steps.map((x) => x.name),
      price_lines: Object.values(s.items).map((i) => ({
        item: i.label, amount: i.amount, first_seen_on: (s.steps[i.firstStep] || {}).name, added_by: i.origin, removed_by_fix: !!i.removed
      })),
      findings: allFindings().map((f) => ({ pattern: DPB.PATTERNS[f.pattern].name, what: f.title, cost: f.cost, detail: f.explain }))
    };
    const day = new Date().toISOString().slice(0, 10);
    const blob = new Blob([JSON.stringify(ledger, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    download(`dark-pattern-evidence-${s.site.replace(/[^a-z0-9.-]/gi, '_')}-${day}.json`, url);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    if (P.isExtension) {
      host.style.visibility = 'hidden';
      await U.sleep(80);
      const shot = await P.send({ type: 'capture' });
      host.style.visibility = '';
      if (shot && shot.dataUrl) download(`dark-pattern-screenshot-${day}.png`, shot.dataUrl);
      else flash('Ledger saved. For a screenshot too, click the extension icon once, then try again.');
      return;
    }
    flash('Ledger saved.');
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------

  async function openAsNewVisitor(flightId) {
    const res = await DPB.lookahead.openAsNewVisitor(flightId).catch(() => null);
    if (!res || !res.ok) return flash(`Couldn't open a private window${res && res.error ? ` (${res.error})` : ''}. Open this page in an incognito window yourself to see the new-visitor price.`);
    flash(res.extensionThere ? 'Opened a private window as a new visitor. Pick the same flight there.'
      : 'Opened a private window as a new visitor. Pick the same flight there. (Dark Pattern Buster is off in private windows unless you allow it in chrome://extensions.)');
  }

  function flash(message) {
    ui.message = message;
    O.render();
    clearTimeout(flash.t);
    flash.t = setTimeout(() => { ui.message = null; O.render(); }, 5000);
  }

  // A price line in "What you're paying for": scroll to it on the page and make it pulse.
  function lineByKey(key) {
    return summaryLines().find((l) => l.key === key) || null;
  }

  function highlight(el) {
    if (!el || !el.isConnected) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => {
      const r = el.getBoundingClientRect();
      const ring = document.createElement('div');
      ring.className = 'pulse';
      Object.assign(ring.style, { left: r.left - 6 + 'px', top: r.top - 6 + 'px', width: r.width + 12 + 'px', height: r.height + 12 + 'px' });
      layer.append(ring);
      ring.animate([{ boxShadow: '0 0 0 0 rgba(37,99,235,.55)' }, { boxShadow: '0 0 0 14px rgba(37,99,235,0)' }], { duration: 900, iterations: 3 });
      setTimeout(() => ring.remove(), 2800);
    }, 450);
  }

  function showLine(key) {
    const line = lineByKey(key);
    if (!line) return;
    const a = DPB.fixer.lineActions(line);
    highlight(a.show);
  }

  async function removeLine(key) {
    const line = lineByKey(key);
    if (!line || ui.busy) return;
    const a = DPB.fixer.lineActions(line);
    if (!a.remove) {
      highlight(a.show);
      flash(`${U.short(line.label, 30)}: this site has no remove button for it here. ${a.where ? `It was added with "${a.where}". ` : ''}I've scrolled to it: undo it there.`);
      return;
    }
    ui.busy = true;
    O.render();
    const res = await DPB.fixer.removeLine(line);
    ui.busy = false;
    if (res.ok) flash(`Removed ${U.short(line.label, 30)}: the site's total dropped by ${money(res.dropped)} to ${money(res.after)}.`);
    else {
      highlight(a.show);
      flash(`I clicked "${U.short(a.remove.label, 24)}" but the site's total didn't drop. I've scrolled to ${U.short(line.label, 30)}: check it there.`);
    }
    O.render();
  }

  async function onPanelClick(e) {
    if (e.target.closest('.switch')) return;
    const t = e.target.closest('[data-fresh],[data-collapse],[data-fix],[data-undo],[data-speak],[data-lang],[data-complaint],[data-copy],[data-evidence],[data-open],[data-earlier],[data-lookahead-retry],[data-profile],[data-remove],[data-line],[data-review-toggle],[data-review-wording],[data-price-report]');
    if (!t) return;
    if (t.hasAttribute('data-fresh')) return openAsNewVisitor(t.getAttribute('data-fresh'));
    if (t.hasAttribute('data-price-report')) {
      const alert = DPB.state.priceAlert;
      if (!alert) return;
      const data = new Blob([JSON.stringify({ currency: 'INR', ...alert }, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(data);
      download('checkout-price-report.json', url);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return;
    }
    if (t.hasAttribute('data-review-toggle')) {
      ui.reviewOpen = !ui.reviewOpen;
      return O.render();
    }
    if (t.hasAttribute('data-review-wording')) {
      const snap = DPB.state.snapshot;
      const text = panel.querySelector('[data-review-choice]').value;
      const choice = DPB.ai.reviewOptions(snap).find((o) => o.text === text);
      if (!choice || ui.reviewBusy) return;
      ui.reviewChoice = text;
      ui.reviewBusy = true;
      ui.wordingReview = null;
      O.render();
      const verdict = await DPB.ai.review(choice);
      const insufficient = verdict.pattern === 'insufficient_evidence' || verdict.confidence === 'low';
      const message = verdict.error === 'private' ? 'Choose wording without personal or payment details.'
        : verdict.error === 'budget' ? 'Wording review limit reached for this checkout.'
        : verdict.error || verdict.fallback_reason ? 'AI wording review is unavailable right now.'
        : insufficient ? 'There is not enough evidence to assess this wording.'
        : verdict.pattern === 'none' ? 'No pressure or confusing wording found in this label.'
        : verdict.explanation;
      ui.wordingReview = { step: snap.step, text, message, evidence: insufficient ? null : verdict.evidence };
      ui.reviewBusy = false;
      return O.render();
    }
    if (t.hasAttribute('data-remove')) return removeLine(t.getAttribute('data-remove'));
    if (t.hasAttribute('data-line')) return showLine(t.getAttribute('data-line'));
    if (t.hasAttribute('data-collapse')) return toggle(true);
    if (t.hasAttribute('data-lookahead-retry')) return DPB.lookahead && DPB.lookahead.retry();
    if (t.hasAttribute('data-profile')) return DPB.platform.send({ type: 'open:profile' });
    if (t.hasAttribute('data-fix')) {
      ui.busy = true;
      O.render();
      await onFix();
      ui.busy = false;
      return O.render();
    }
    if (t.hasAttribute('data-undo')) {
      ui.busy = true;
      O.render();
      await onUndo();
      ui.busy = false;
      return O.render();
    }
    if (t.hasAttribute('data-speak')) return speak();
    if (t.hasAttribute('data-lang')) {
      DPB.state.lang = t.getAttribute('data-lang');
      const saved = (await P.get('local', 'settings')) || {};
      saved.lang = DPB.state.lang;
      await P.set('local', 'settings', saved);
      return O.render();
    }
    if (t.hasAttribute('data-complaint')) {
      ui.complaint = !ui.complaint;
      return O.render();
    }
    if (t.hasAttribute('data-copy')) {
      try {
        await navigator.clipboard.writeText(complaintText());
        flash('Complaint text copied.');
      } catch (err) {
        panel.querySelector('textarea').select();
        flash('Select all and copy the text.');
      }
      return;
    }
    if (t.hasAttribute('data-evidence')) return saveEvidence();
    if (t.hasAttribute('data-earlier')) {
      ui.earlier = !ui.earlier;
      return O.render();
    }
    if (t.hasAttribute('data-open')) {
      const id = t.getAttribute('data-open');
      ui.open = ui.open === id ? null : id;
      O.render();
      if (t.getAttribute('data-live')) focusFinding(id);
    }
  }

  function onPanelChange(e) {
    if (e.target.hasAttribute('data-review-choice')) {
      ui.reviewChoice = e.target.value;
      ui.wordingReview = null;
      return O.render();
    }
    const id = e.target.getAttribute('data-toggle');
    if (!id) return;
    DPB.state.enabled[id] = e.target.checked;
    O.render();
  }
})();
