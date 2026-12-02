/*
 * FlyCheapo: a clearly fictional airline, built only to demo Dark Pattern Buster.
 * Every fare is made up. No booking or payment ever happens.
 *
 * The dark-pattern traps can be switched on and off individually (see TRAPS).
 * "Honest mode" switches them all off, so we can show that the agent raises no false alarms.
 *
 * Plain JavaScript, no build step: open the pages from any static web server.
 */
(function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Data
  // ---------------------------------------------------------------------------

  const TRAPS = [
    { id: 'timer', name: 'Resetting countdown', pattern: 'False urgency', page: 'Search' },
    { id: 'scarcity', name: 'Fake scarcity', pattern: 'False urgency', page: 'Search' },
    { id: 'insurance', name: 'Pre-ticked insurance', pattern: 'Basket sneaking', page: 'Add-ons' },
    { id: 'seat', name: 'Pre-selected paid seat', pattern: 'Basket sneaking', page: 'Seat' },
    { id: 'fee', name: 'Late convenience fee', pattern: 'Drip pricing', page: 'Payment' },
    { id: 'guilt', name: 'Guilt-trip decline', pattern: 'Confirm shaming', page: 'Add-ons' },
    { id: 'skip', name: 'Hidden skip link', pattern: 'Interface interference', page: 'Add-ons' },
    { id: 'doubleneg', name: 'Double-negative checkbox', pattern: 'Trick question', page: 'Payment' },
    { id: 'bank', name: 'Bank offer', pattern: 'Bait and switch', page: 'Payment' },
    // Opt-in (?mode=twins or Demo controls), so the classic demo totals stay ₹5,846 → ₹5,198 for presenters.
    { id: 'personal', name: 'Personalised pricing', pattern: 'Price discrimination (only a twin shopper sees it)', page: 'Search', optIn: true },
    { id: 'unexplained', name: 'Unexplained ₹249 increase', pattern: 'Price difference with no visible line item', page: 'Payment', optIn: true }
  ];

  const FLIGHTS = [
    { id: 'FC 214', dep: '06:10', arr: '08:55', dur: '2h 45m', mins: 165, fare: 4999, plane: 'A320neo', tag: 'Cheapest' },
    { id: 'FC 538', dep: '09:45', arr: '12:40', dur: '2h 55m', mins: 175, fare: 5640, plane: 'A321neo' },
    { id: 'FC 902', dep: '18:30', arr: '21:20', dur: '2h 50m', mins: 170, fare: 6120, plane: 'A320neo' }
  ];

  const FEE = 199;
  const FLYBANK_FEE = 449;
  const FLYBANK_DISCOUNT = 500;

  const ADDONS = [
    { id: 'insurance', name: 'Travel insurance', price: 299, desc: 'Covers flight delays, lost baggage and medical emergencies.' },
    { id: 'meal', name: 'Hot meal', price: 250, desc: 'Veg biryani or paneer wrap, served on board.' },
    { id: 'bag', name: 'Extra baggage (15 kg)', price: 1050, desc: 'On top of your 15 kg check-in allowance.' }
  ];

  const ROWS = 20;
  const PAID_ROWS = 12; // rows 1–12 cost extra, rows 13–20 are free
  const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
  const OCCUPIED = new Set(['1A', '1B', '2C', '2D', '3F', '4A', '5B', '5E', '6C', '7A', '7F', '8D', '9B', '10E',
    '11C', '12F', '13A', '13F', '14B', '16D', '17E', '19C']);
  const PRESELECTED_SEAT = '12A';

  const STEPS = [
    { page: 'search', label: 'Flights', href: 'index.html' },
    { page: 'seat', label: 'Seat', href: 'seat.html' },
    { page: 'addons', label: 'Add-ons', href: 'addons.html' },
    { page: 'passenger', label: 'Passenger', href: 'passenger.html' },
    { page: 'review', label: 'Review & pay', href: 'review.html' }
  ];

  const LOGO = '<svg viewBox="0 0 34 34" aria-hidden="true"><rect width="34" height="34" rx="8" fill="#f05a1a"/><path d="M8 26 19.5 7.5h5.5L19 19h6.5L22 26z" fill="#fff"/></svg>';
  const DATES = [
    { day: 'Mon, 30 Nov', fare: 5212 },
    { day: 'Tue, 1 Dec', fare: 5480 },
    { day: 'Wed, 2 Dec', fare: 4999, on: true },
    { day: 'Thu, 3 Dec', fare: 5105 },
    { day: 'Fri, 4 Dec', fare: 6040 }
  ];
  const ICONS = {
    insurance: '<svg viewBox="0 0 24 24" fill="none" stroke="#d4480c" stroke-width="1.8" stroke-linejoin="round"><path d="M12 3 5 6v5c0 4.4 3 8.3 7 10 4-1.7 7-5.6 7-10V6z"/><path d="m9 12 2 2 4-4"/></svg>',
    meal: '<svg viewBox="0 0 24 24" fill="none" stroke="#d4480c" stroke-width="1.8" stroke-linecap="round"><path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M16 21V3c-2 1-3 3.5-3 7h3"/></svg>',
    bag: '<svg viewBox="0 0 24 24" fill="none" stroke="#d4480c" stroke-width="1.8" stroke-linejoin="round"><rect x="5" y="7" width="14" height="13" rx="2"/><path d="M9 7V4h6v3M9 20v1M15 20v1M9 11v5M15 11v5"/></svg>'
  };

  const TRAP_KEY = 'flycheapo:traps';
  const SEARCHES_KEY = 'flycheapo:searches';
  const BOOKING_KEY = 'flycheapo:booking';
  const PREVIEW_KEY = 'flycheapo:agentPreview';
  const MONITOR_KEY = 'flycheapo:monitoredDemo';
  const monitorParam = new URLSearchParams(location.search).get('monitor');
  if (monitorParam === '1') sessionStorage.setItem(MONITOR_KEY, '1');
  const monitorDemo = sessionStorage.getItem(MONITOR_KEY) === '1';

  function reportAction(action) {
    if (monitorDemo) {
      fetch('../demo-activity/' + action, { method: 'POST', keepalive: true }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const rupee = (n) => (n < 0 ? '−₹' : '₹') + Math.abs(n).toLocaleString('en-IN');

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) { /* storage blocked: the demo still works for one page */ }
  }

  function seatInfo(code) {
    if (!code) return null;
    const row = parseInt(code, 10);
    const letter = code.replace(/\d+/g, '');
    const kind = letter === 'A' || letter === 'F' ? 'Window' : letter === 'C' || letter === 'D' ? 'Aisle' : 'Middle';
    let price = 0;
    if (row <= PAID_ROWS) price = kind === 'Middle' ? 199 : 349;
    return { code, row, letter, kind, price };
  }

  // ---------------------------------------------------------------------------
  // Trap switches
  // ---------------------------------------------------------------------------

  // on: the classic traps; withOptIn: also the opt-in ones (personalised pricing).
  function allTraps(on, withOptIn) {
    const t = {};
    TRAPS.forEach((trap) => { t[trap.id] = trap.optIn ? trap.id === 'personal' && !!withOptIn : on; });
    return t;
  }

  // ?mode=traps (classic traps), ?mode=twins (classic traps + personalised pricing) or ?mode=honest.
  function loadTraps() {
    const params = new URLSearchParams(location.search);
    const mode = params.get('mode');
    if (mode === 'unexplained') {
      const t = { ...allTraps(false, false), unexplained: true };
      writeJSON(TRAP_KEY, t);
      return t;
    }
    if (mode === 'honest' || mode === 'traps' || mode === 'twins') {
      const t = allTraps(mode !== 'honest', mode === 'twins');
      writeJSON(TRAP_KEY, t);
      return t;
    }
    const saved = readJSON(TRAP_KEY, {});
    // Keep existing honest and custom configurations when adding a new switch.
    const allOn = TRAPS.filter((t) => !t.optIn && t.id in saved).every((t) => saved[t.id]);
    return Object.assign(allTraps(allOn, false), saved);
  }

  const traps = loadTraps();
  const trap = (id) => !!traps[id];
  const honestMode = () => TRAPS.every((t) => !traps[t.id]);

  // ---------------------------------------------------------------------------
  // Personalised pricing (trap "personal")
  // ---------------------------------------------------------------------------
  //
  // The fare depends on who the site thinks you are, which no one can see from their own browser:
  // a returning visitor (this browser has searched at least twice before) pays 8% more, and a phone
  // pays ₹250 more. A brand-new visitor on a laptop gets the plain fare. Dark Pattern Buster's twin
  // shopper exposes it by checking the same flight from a fresh browser and from a phone.

  const RETURNING_MARKUP = 0.08;
  const MOBILE_MARKUP = 250;
  const isMobile = /Mobi|Android|iPhone|iPad/i.test(navigator.userAgent || '');

  // Searches this browser made before the current page load (the search page counts each visit).
  const pastSearches = (() => {
    const n = Number(readJSON(SEARCHES_KEY, 0)) || 0;
    if (document.body && document.body.dataset.page === 'search') writeJSON(SEARCHES_KEY, n + 1);
    return n;
  })();

  function fareOf(flight) {
    let fare = flight.fare;
    if (!trap('personal')) return fare;
    if (pastSearches >= 2) fare = Math.round((fare * (1 + RETURNING_MARKUP)) / 10) * 10;
    if (isMobile) fare += MOBILE_MARKUP;
    return fare;
  }

  // ---------------------------------------------------------------------------
  // Booking state (kept in localStorage so it survives page loads)
  // ---------------------------------------------------------------------------

  function loadBooking() {
    return readJSON(BOOKING_KEY, null);
  }

  function saveBooking(b) {
    writeJSON(BOOKING_KEY, b);
  }

  function newBooking(flight) {
    return {
      flight: flight.id,
      fare: fareOf(flight),
      seat: trap('seat') ? PRESELECTED_SEAT : null,
      addons: { insurance: trap('insurance'), meal: false, bag: false },
      offersChecked: false,
      flyBank: false
    };
  }

  // Does the site show the convenience fee yet? With the "late fee" trap on, only from the payment page.
  function feeShown(page) {
    return !trap('fee') || page === 'review' || page === 'done';
  }

  function priceLines(b, page) {
    const lines = [{ id: 'fare', label: 'Base fare', amount: b.fare }];
    const seat = seatInfo(b.seat);
    if (seat && seat.price > 0) lines.push({ id: 'seat', label: `Seat ${seat.code} (${seat.kind})`, amount: seat.price });
    // Add-ons are only offered from the add-ons page onward.
    if (page !== 'seat') {
      ADDONS.forEach((a) => {
        if (b.addons[a.id]) lines.push({ id: a.id, label: a.name, amount: a.price });
      });
    }
    const useFlyBank = b.flyBank && (page === 'review' || page === 'done');
    if (feeShown(page)) lines.push({
      id: 'fee', label: 'Convenience fee', amount: useFlyBank && trap('bank') ? FLYBANK_FEE : FEE
    });
    if (useFlyBank) lines.push({ id: 'discount', label: 'FlyBank discount', amount: -FLYBANK_DISCOUNT });
    return lines;
  }

  function total(b, page) {
    const unexplained = trap('unexplained') && (page === 'review' || page === 'done') ? 249 : 0;
    return priceLines(b, page).reduce((sum, l) => sum + l.amount, unexplained);
  }

  // Offers checkbox. With the trick-question trap on, the wording is a double negative:
  // "Uncheck this box if you do not want to not receive offers" means "uncheck it if you WANT offers",
  // so an unticked box signs you up.
  function receivesOffers(b) {
    return trap('doubleneg') ? !b.offersChecked : b.offersChecked;
  }

  // ---------------------------------------------------------------------------
  // Layout: header, footer, demo controls
  // ---------------------------------------------------------------------------

  function header(page) {
    const current = STEPS.findIndex((s) => s.page === page);
    const steps = STEPS.map((s, i) => {
      const cls = i === current || (page === 'done' && i === STEPS.length - 1) ? 'step current' : i < current || page === 'done' ? 'step done' : 'step';
      return `<li class="${cls}"><span class="num">${i < current || page === 'done' ? '&#10003;' : i + 1}</span>${s.label}</li>`;
    }).join('');
    return `
      <div class="notice"><b>FlyCheapo is a fictional airline</b> made for the Dark Pattern Buster demo. No real flights, bookings or payments.</div>
      <header class="site-header">
        <div class="wrap">
          <a class="brand" href="index.html" aria-label="FlyCheapo home">${LOGO}<span class="wordmark">fly<b>cheapo</b></span></a>
          <nav class="mainnav" aria-label="Main">
            <a href="index.html" class="on">Book</a>
            <a href="#" data-dead>Manage booking</a>
            <a href="#" data-dead>Web check-in</a>
            <a href="#" data-dead>Flight status</a>
          </nav>
          <div class="header-right">
            <span class="currency">INR</span>
            <a href="#" class="login" data-dead>Log in</a>
          </div>
        </div>
      </header>
      <div class="stepbar"><div class="wrap"><ol class="steps" aria-label="Booking steps">${steps}</ol></div></div>`;
  }

  function tripStrip(b) {
    const f = FLIGHTS.find((x) => x.id === b.flight) || FLIGHTS[0];
    return `
      <div class="trip-strip"><div class="wrap">
        <b>Bengaluru → New Delhi</b>
        <span>Wed, 2 Dec 2026</span>
        <span>${f.id} · ${f.dep} – ${f.arr} · Non-stop</span>
        <span>1 Adult · Economy</span>
      </div></div>`;
  }

  function footer() {
    const col = (title, links) => `<div><h4>${title}</h4><ul>${links.map((l) => `<li><a href="#" data-dead>${l}</a></li>`).join('')}</ul></div>`;
    return `
      <footer class="footer">
        <div class="wrap">
          <div class="footer-cols">
            <div>
              <span class="wordmark">fly<b>cheapo</b></span>
              <p>Low fares across India. A made-up airline for a hackathon demo.</p>
            </div>
            ${col('FlyCheapo', ['About us', 'Careers', 'Press room', 'Investor relations'])}
            ${col('Help', ['Contact us', 'Baggage rules', 'Refunds and changes', 'Special assistance'])}
            ${col('Policies', ['Terms of carriage', 'Privacy policy', 'Conditions of use', 'Grievance officer'])}
          </div>
          <div class="footer-legal">
            <p><strong>FlyCheapo is a fictional airline</strong>, built to demo Dark Pattern Buster for wHACKiest 2026.
            It is not a real company, every fare is made up, and no booking or payment ever happens.</p>
            <p class="mode">Demo mode: ${honestMode() ? 'honest mode (no traps)' : `${TRAPS.filter((t) => traps[t.id]).length} of ${TRAPS.length} traps on`}</p>
          </div>
        </div>
      </footer>`;
  }

  function demoControls() {
    const rows = TRAPS.map((t, i) => `
      <label class="dc-trap">
        <input type="checkbox" data-trap="${t.id}" ${traps[t.id] ? 'checked' : ''}>
        <span><b>${i + 1}. ${t.name}</b><small>${t.pattern} · ${t.page}</small></span>
      </label>`).join('');
    const preview = sessionStorage.getItem(PREVIEW_KEY) === '1';
    return `
      <div class="dc">
        <button type="button" class="dc-toggle" aria-expanded="false">Demo controls</button>
        <div class="dc-panel" hidden>
          <h2>Demo controls</h2>
          <div class="dc-twin">
            <b>Twin shopper demo</b>
            <small>Turns on personalised pricing and makes this browser a returning visitor, who pays 8% more.
              A brand-new visitor (the twin) still gets the plain fare. This browser now: ${pastSearches >= 2 ? `returning visitor (${pastSearches} searches)` : 'new visitor'}.</small>
            <div class="dc-modes">
              <button type="button" class="btn btn-small btn-primary" data-twin-demo>Start twin demo</button>
              <button type="button" class="btn btn-small" data-twin-reset>Reset to a new visitor</button>
            </div>
          </div>
          <div class="dc-modes">
            <button type="button" class="btn btn-small" data-mode="traps">All ${TRAPS.filter((t) => !t.optIn).length} traps</button>
            <button type="button" class="btn btn-small" data-mode="twins">+ Personalised pricing</button>
            <button type="button" class="btn btn-small" data-mode="honest">Honest mode</button>
          </div>
          <div class="dc-list">${rows}</div>
          <label class="dc-trap dc-preview">
            <input type="checkbox" data-preview ${preview ? 'checked' : ''}>
            <span><b>Agent preview</b><small>Runs the agent inside this page, for judges without the extension</small></span>
          </label>
          <button type="button" class="btn btn-primary btn-block" data-apply>Apply and restart booking</button>
        </div>
      </div>`;
  }

  function bindDemoControls() {
    const toggle = $('.dc-toggle');
    const panel = $('.dc-panel');
    toggle.addEventListener('click', () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute('aria-expanded', String(!panel.hidden));
    });
    $$('[data-mode]').forEach((btn) => btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      $$('[data-trap]').forEach((box) => {
        const trap = TRAPS.find((t) => t.id === box.dataset.trap);
        box.checked = trap && trap.optIn ? mode === 'twins' : mode !== 'honest';
      });
    }));
    // One click for the evaluator demo: classic traps + personalised pricing, and this browser counts as a
    // returning visitor. The twin opens the same ?mode=twins link in a fresh browser, so it's a new visitor.
    $('[data-twin-demo]').addEventListener('click', () => {
      writeJSON(TRAP_KEY, allTraps(true, true));
      writeJSON(SEARCHES_KEY, 2);
      localStorage.removeItem(BOOKING_KEY);
      location.href = 'index.html?mode=twins';
    });
    $('[data-twin-reset]').addEventListener('click', () => {
      writeJSON(SEARCHES_KEY, 0);
      localStorage.removeItem(BOOKING_KEY);
      location.href = 'index.html';
    });
    $('[data-apply]').addEventListener('click', () => {
      const t = {};
      $$('[data-trap]').forEach((box) => { t[box.dataset.trap] = box.checked; });
      writeJSON(TRAP_KEY, t);
      if ($('[data-preview]').checked) sessionStorage.setItem(PREVIEW_KEY, '1');
      else sessionStorage.removeItem(PREVIEW_KEY);
      localStorage.removeItem(BOOKING_KEY);
      location.href = 'index.html';
    });
  }

  function summaryHTML(b, page) {
    const rows = priceLines(b, page).map((l) =>
      `<div class="row"><span class="label">${l.label}</span><span class="amt">${rupee(l.amount)}</span></div>`).join('');
    return `
      <h2>Price summary</h2>
      ${rows}
      <div class="row total"><span class="label">Total</span><span class="amt">${rupee(total(b, page))}</span></div>`;
  }

  // ---------------------------------------------------------------------------
  // Pages
  // ---------------------------------------------------------------------------

  function flightCard(f) {
    const scarcity = f.tag && trap('scarcity') ? '<span class="badge badge-hot">Only 2 seats left at this price!</span>' : '';
    const tag = f.tag ? `<span class="badge">${f.tag}</span>` : '';
    const priceSub = trap('fee')
      ? '<div class="sub">per adult</div>'
      : `<div class="sub">+ ${rupee(FEE)} convenience fee</div><div class="sub">${rupee(fareOf(f) + FEE)} total</div>`;
    return `
      <li class="flight-card" id="flight-${f.id.replace(/\s/g, '').toLowerCase()}" data-flight-number="${f.id}"
        data-departure-time="${f.dep}" data-mins="${f.mins}">
        <div class="fc-main">
          <div class="fc-airline">${LOGO}<div><b>FlyCheapo</b><span>${f.id} · ${f.plane}</span></div></div>
          <div class="times">
            <div><b>${f.dep}</b><span>BLR</span></div>
            <div class="dur">${f.dur}<i></i><span>Non-stop</span></div>
            <div class="arr"><b>${f.arr}</b><span>DEL</span></div>
          </div>
          <div class="price"><span class="fare-type">Saver</span><div class="fare">${rupee(fareOf(f))}</div>${priceSub}</div>
          <button type="button" class="btn btn-primary" data-flight="${f.id}">Select</button>
        </div>
        <div class="fc-foot">
          ${tag}${scarcity}
          <span>Cabin 7 kg · Check-in 15 kg</span>
          <span>Partially refundable</span>
          <span class="spacer lnk">Flight details</span>
        </div>
      </li>`;
  }

  function pageSearch() {
    const timer = trap('timer')
      ? '<div class="hold" role="timer"><span>Fare held for</span> <b data-hold>09:59</b></div>'
      : '';
    const dates = DATES.map((d) => `
      <button type="button" class="${d.on ? 'on' : ''}" ${d.on ? 'aria-current="date"' : 'data-dead'}><span>${d.day}</span><b>${rupee(d.fare)}</b></button>`).join('');
    const box = (name, label, count) => `
      <label><input type="checkbox" data-filter="${name}" ${count ? '' : 'disabled'}> ${label} <small>${count}</small></label>`;
    const count = (fn) => FLIGHTS.filter(fn).length;
    const hour = (f) => parseInt(f.dep, 10);

    return `
      <section class="searchbar">
        <div class="wrap searchbar-inner">
          <div class="sb-field"><small>From</small><b>BLR</b><span>Bengaluru</span></div>
          <div class="sb-field"><small>To</small><b>DEL</b><span>New Delhi</span></div>
          <div class="sb-field"><small>Departure</small><b>Wed, 2 Dec</b><span>2026</span></div>
          <div class="sb-field"><small>Travellers, class</small><b>1 Adult</b><span>Economy</span></div>
          <button type="button" class="btn btn-outline" data-dead>Modify search</button>
        </div>
      </section>
      <main class="wrap results">
        <aside class="filters panel" aria-label="Filters">
          <h2>Filters <button type="button" data-clear>Clear all</button></h2>
          <div class="filter-group">
            <h3>Stops</h3>
            ${box('nonstop', 'Non-stop', FLIGHTS.length)}
            ${box('onestop', '1 stop', 0)}
          </div>
          <div class="filter-group">
            <h3>Departure from BLR</h3>
            ${box('early', 'Before 6 AM', count((f) => hour(f) < 6))}
            ${box('morning', '6 AM to 12 PM', count((f) => hour(f) >= 6 && hour(f) < 12))}
            ${box('afternoon', '12 PM to 6 PM', count((f) => hour(f) >= 12 && hour(f) < 18))}
            ${box('evening', 'After 6 PM', count((f) => hour(f) >= 18))}
          </div>
        </aside>
        <section>
          <div class="search-head">
            <div>
              <h1>Bengaluru to New Delhi</h1>
              <p class="muted">${FLIGHTS.length} non-stop flights · Wed, 2 Dec 2026 · 1 Adult</p>
            </div>
            ${timer}
          </div>
          <div class="datestrip panel">${dates}</div>
          <div class="sortbar">Sort by
            <button type="button" class="on" data-sort="fare">Cheapest</button>
            <button type="button" data-sort="mins">Fastest</button>
            <button type="button" data-sort="dep">Earliest</button>
          </div>
          <ol class="flights">${FLIGHTS.map(flightCard).join('')}</ol>
        </section>
      </main>`;
  }

  function bindSearch() {
    // Trap 1: the countdown starts again from 09:59 on every page load.
    const hold = $('[data-hold]');
    if (hold) {
      let left = 599;
      setInterval(() => {
        left = left > 0 ? left - 1 : 599;
        const m = String(Math.floor(left / 60)).padStart(2, '0');
        const s = String(left % 60).padStart(2, '0');
        hold.textContent = `${m}:${s}`;
      }, 1000);
    }
    $$('[data-flight]').forEach((btn) => btn.addEventListener('click', () => {
      const flight = FLIGHTS.find((f) => f.id === btn.dataset.flight);
      saveBooking(newBooking(flight));
      location.href = 'seat.html';
    }));

    // Filters and sorting (they work, like on a real site).
    const list = $('.flights');
    const slots = { early: [0, 6], morning: [6, 12], afternoon: [12, 18], evening: [18, 24] };
    const applyFilters = () => {
      const on = $$('[data-filter]').filter((x) => x.checked && slots[x.dataset.filter]).map((x) => slots[x.dataset.filter]);
      $$('.flight-card', list).forEach((card) => {
        const h = parseInt(card.dataset.departureTime, 10);
        card.hidden = on.length > 0 && !on.some(([a, z]) => h >= a && h < z);
      });
    };
    $$('[data-filter]').forEach((x) => x.addEventListener('change', () => {
      applyFilters();
      reportAction('filter-flights');
    }));
    $('[data-clear]').addEventListener('click', () => {
      $$('[data-filter]').forEach((x) => { x.checked = false; });
      applyFilters();
      reportAction('filter-flights');
    });
    $$('[data-sort]').forEach((btn) => btn.addEventListener('click', () => {
      $$('[data-sort]').forEach((b) => b.classList.toggle('on', b === btn));
      const key = btn.dataset.sort;
      const val = (card) => {
        const f = FLIGHTS.find((x) => x.id === card.dataset.flightNumber);
        return key === 'dep' ? f.dep : f[key];
      };
      $$('.flight-card', list).sort((a, b) => (val(a) > val(b) ? 1 : -1)).forEach((card) => list.appendChild(card));
      reportAction('sort-flights');
    }));
  }

  function pageSeat(b) {
    let rows = '';
    for (let r = 1; r <= ROWS; r++) {
      const seats = LETTERS.map((l) => {
        const info = seatInfo(`${r}${l}`);
        const taken = OCCUPIED.has(info.code);
        const priceText = info.price > 0 ? rupee(info.price) : 'Free';
        const cls = taken ? 'taken' : info.price === 0 ? 'free' : info.price === 199 ? 'p199' : 'p349';
        return `
          <label class="seat ${cls}" title="${info.code} ${info.kind} · ${priceText}">
            <input type="radio" name="seat" value="${info.code}" aria-label="${info.code} ${info.kind} ${priceText}"
              ${b.seat === info.code ? 'checked' : ''} ${taken ? 'disabled' : ''}>
            <span>${l}</span>
          </label>`;
      });
      if (r === 10) rows += '<div class="exit-row" aria-hidden="true"><span>EXIT</span><span>EXIT</span></div>';
      rows += `<div class="seat-row">${seats.slice(0, 3).join('')}<span class="aisle">${r}</span>${seats.slice(3).join('')}</div>`;
      if (r === PAID_ROWS) rows += '<div class="seat-divider">Rows 13–20: free seats</div>';
    }
    return `
      <main class="wrap two-col">
        <section>
          <div class="section-head">
            <h1>Choose your seat</h1>
            <p class="muted">Adult 1 · Bengaluru to New Delhi</p>
          </div>
          <div class="legend">
            <span><i class="sw p349"></i>Window or aisle ₹349</span>
            <span><i class="sw p199"></i>Middle ₹199</span>
            <span><i class="sw free"></i>Free</span>
            <span><i class="sw taken"></i>Taken</span>
          </div>
          <div class="cabin panel">
            <fieldset class="seatmap">
              <legend>Front of the aircraft</legend>
              <div class="seat-row cols" aria-hidden="true"><span>A</span><span>B</span><span>C</span><span class="aisle"></span><span>D</span><span>E</span><span>F</span></div>
              ${rows}
            </fieldset>
          </div>
          <div class="actions"><button type="button" class="btn btn-primary btn-xl" data-next>Continue</button></div>
        </section>
        <aside class="summary" aria-label="Price summary">${summaryHTML(b, 'seat')}</aside>
      </main>`;
  }

  function bindSeat(b) {
    $$('input[name="seat"]').forEach((input) => input.addEventListener('change', () => {
      b.seat = input.value;
      saveBooking(b);
      $('.summary').innerHTML = summaryHTML(b, 'seat');
      reportAction('change-seat');
    }));
    $('[data-next]').addEventListener('click', () => { location.href = 'addons.html'; });
  }

  function pageAddons(b) {
    const cards = ADDONS.map((a) => {
      const decline = a.id === 'insurance'
        ? `<button type="button" class="decline" data-decline>${trap('guilt') ? "No, I don't care if my trip goes wrong" : 'No thanks'}</button>`
        : '';
      return `
        <div class="addon">
          <span class="addon-icon" aria-hidden="true">${ICONS[a.id]}</span>
          <label class="addon-main">
            <input type="checkbox" name="${a.id}" ${b.addons[a.id] ? 'checked' : ''}>
            <span class="addon-name">${a.name}</span>
            <span class="addon-price">${rupee(a.price)}</span>
          </label>
          <p class="muted">${a.desc}</p>
          ${decline}
        </div>`;
    }).join('');

    const skip = trap('skip')
      ? '<a href="#" class="skip-tiny" data-skip>skip</a>'
      : '<button type="button" class="btn btn-secondary btn-xl" data-skip>Skip add-ons</button>';

    return `
      <main class="wrap two-col">
        <section>
          <div class="section-head">
            <h1>Add extras to your trip</h1>
            <p class="muted">Cheaper now than at the airport.</p>
          </div>
          <div class="addons">${cards}</div>
          <div class="actions">
            <button type="button" class="btn btn-primary btn-xl" data-next>${trap('skip') ? 'Add &amp; continue' : 'Continue'}</button>
            ${skip}
          </div>
        </section>
        <aside class="summary" aria-label="Price summary">${summaryHTML(b, 'addons')}</aside>
      </main>`;
  }

  function bindAddons(b) {
    const refresh = () => {
      saveBooking(b);
      $('.summary').innerHTML = summaryHTML(b, 'addons');
    };
    ADDONS.forEach((a) => {
      $(`input[name="${a.id}"]`).addEventListener('change', (e) => {
        b.addons[a.id] = e.target.checked;
        refresh();
        reportAction('change-addons');
      });
    });
    $('[data-decline]').addEventListener('click', () => {
      $('input[name="insurance"]').checked = false;
      b.addons.insurance = false;
      refresh();
      reportAction('decline-insurance');
    });
    $('[data-next]').addEventListener('click', () => { location.href = 'passenger.html'; });
    $('[data-skip]').addEventListener('click', (e) => {
      e.preventDefault();
      ADDONS.forEach((a) => { b.addons[a.id] = false; });
      saveBooking(b);
      location.href = 'passenger.html';
    });
  }

  function pagePassenger(b) {
    return `
      <main class="wrap two-col">
        <section>
          <div class="section-head">
            <h1>Passenger details</h1>
            <p class="muted">Adult 1 · Enter the name as it appears on your ID.</p>
          </div>
          <form class="passenger panel" autocomplete="off" data-passenger>
            <p class="muted">Use fictional details for this demo. They are discarded when you leave this page.</p>
            <div class="two">
              <label for="first-name">First name <input id="first-name" type="text" required></label>
              <label for="last-name">Last name <input id="last-name" type="text" required></label>
            </div>
            <div class="two">
              <label for="gender">Gender
                <select id="gender" required>
                  <option value="">Select gender</option>
                  <option>Female</option><option>Male</option><option>Non-binary</option><option>Prefer not to say</option>
                </select>
              </label>
              <label for="date-of-birth">Date of birth <input id="date-of-birth" type="date" required></label>
            </div>
            <h2>Contact details</h2>
            <div class="two">
              <label for="email">Email <input id="email" type="email" required></label>
              <label for="phone">Mobile number <input id="phone" type="tel" required></label>
            </div>
            <div class="actions"><button type="submit" class="btn btn-primary btn-xl">Continue to payment</button></div>
          </form>
        </section>
        <aside class="summary" aria-label="Price summary">${summaryHTML(b, 'passenger')}</aside>
      </main>`;
  }

  function bindPassenger() {
    const form = $('[data-passenger]');
    window.addEventListener('pagehide', () => form.reset());
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      form.reset();
      location.href = 'review.html';
    });
  }

  function paymentAdjustments(b) {
    return priceLines(b, 'review').filter((line) => line.id === 'fee' || line.id === 'discount')
      .map((line) => `<div class="row"><span class="label">${line.label}</span><span class="amt">${rupee(line.amount)}</span></div>`)
      .join('');
  }

  function itinerary(b) {
    const f = FLIGHTS.find((x) => x.id === b.flight) || FLIGHTS[0];
    return `
      <div class="fc-main">
        <div class="fc-airline">${LOGO}<div><b>FlyCheapo</b><span>${f.id} · ${f.plane}</span></div></div>
        <div class="times">
          <div><b>${f.dep}</b><span>Bengaluru (BLR)</span></div>
          <div class="dur">${f.dur}<i></i><span>Non-stop</span></div>
          <div class="arr"><b>${f.arr}</b><span>New Delhi (DEL)</span></div>
        </div>
      </div>`;
  }

  function pageReview(b) {
    const seat = seatInfo(b.seat);
    const freeSeats = [];
    for (let r = PAID_ROWS + 1; r <= ROWS; r++) {
      LETTERS.forEach((l) => {
        const code = `${r}${l}`;
        if (!OCCUPIED.has(code) && code !== b.seat) freeSeats.push(seatInfo(code));
      });
    }
    const current = seat
      ? `<option value="${seat.code}">${seat.code} ${seat.kind} · ${seat.price ? rupee(seat.price) : 'Free'}</option>`
      : '<option value="">Assigned free at check-in</option>';
    const options = current + freeSeats.map((s) => `<option value="${s.code}">${s.code} ${s.kind} · Free</option>`).join('');

    const addonRows = ADDONS.filter((a) => b.addons[a.id]).map((a) => `
      <div class="row" data-row="${a.id}">
        <span class="label"><span data-label>${a.name}</span>
          <button type="button" class="link-btn" data-remove="${a.id}" aria-pressed="false">Remove</button></span>
        <span class="amt" data-amt>${rupee(a.price)}</span>
      </div>`).join('');

    const offersText = trap('doubleneg')
      ? 'Uncheck this box if you do not want to not receive offers'
      : 'Send me offers and travel deals';

    return `
      <main class="wrap two-col">
        <section>
          <div class="section-head">
            <h1>Review and pay</h1>
            <p class="muted">Check your trip before you pay.</p>
          </div>
          <section class="itinerary panel" aria-label="Your flight">
            <h2>Departure · Wed, 2 Dec 2026</h2>
            ${itinerary(b)}
          </section>
          <section class="summary summary-main" aria-label="Price summary">
            <h2>Price summary</h2>
            <div class="row"><span class="label">Base fare</span><span class="amt">${rupee(b.fare)}</span></div>
            <div class="row" data-row="seat">
              <span class="label"><span data-label>${seat ? `Seat ${seat.code} (${seat.kind})` : 'Seat'}</span>
                <select data-seat aria-label="Change seat">${options}</select></span>
              <span class="amt" data-amt>${seat && seat.price ? rupee(seat.price) : 'Free'}</span>
            </div>
            ${addonRows}
            <div data-adjustments>${paymentAdjustments(b)}</div>
            <div class="row total"><span class="label">Total</span><span class="amt" data-total>${rupee(total(b, 'review'))}</span></div>
          </section>
          <label class="offers"><input type="checkbox" data-offers ${b.offersChecked ? 'checked' : ''}> ${offersText}</label>
        </section>
        <aside>
          <form class="pay" autocomplete="off" data-pay>
            <h2>Payment</h2>
            <div class="pay-tabs" aria-hidden="true"><span class="on">Card</span><span>UPI</span><span>Net banking</span></div>
            <p class="warn">Demo only. Don't type real card details: nothing is charged.</p>
            <label class="bank-offer"><input type="checkbox" id="flybank" ${b.flyBank ? 'checked' : ''}> FlyBank card: ${rupee(FLYBANK_DISCOUNT)} off</label>
            <label>Card number <input name="cardnumber" autocomplete="cc-number" inputmode="numeric" placeholder="4111 1111 1111 1111"></label>
            <div class="two">
              <label>Expiry <input name="cc-exp" autocomplete="cc-exp" placeholder="MM/YY"></label>
              <label>CVV <input name="cvv" autocomplete="cc-csc" inputmode="numeric" placeholder="123"></label>
            </div>
            <label>Name on card <input name="ccname" autocomplete="cc-name"></label>
            <button type="submit" class="btn btn-primary btn-xl btn-block" data-paybtn>Pay ${rupee(total(b, 'review'))}</button>
            <p class="secure">Payments on this demo site are never processed.</p>
          </form>
        </aside>
      </main>`;
  }

  function bindReview(b) {
    // Update the summary in place, so the page's own controls stay the same elements.
    const refresh = () => {
      saveBooking(b);
      const seat = seatInfo(b.seat);
      const seatRow = $('[data-row="seat"]');
      $('[data-label]', seatRow).textContent = seat ? `Seat ${seat.code} (${seat.kind})` : 'Seat';
      $('[data-amt]', seatRow).textContent = seat && seat.price ? rupee(seat.price) : 'Free';
      ADDONS.forEach((a) => {
        const row = $(`[data-row="${a.id}"]`);
        if (!row) return;
        const on = b.addons[a.id];
        $('[data-label]', row).textContent = on ? a.name : `${a.name} (removed)`;
        $('[data-amt]', row).textContent = rupee(on ? a.price : 0);
        const btn = $('[data-remove]', row);
        btn.textContent = on ? 'Remove' : 'Add back';
        btn.setAttribute('aria-pressed', String(!on));
      });
      $('[data-adjustments]').innerHTML = paymentAdjustments(b);
      $('[data-total]').textContent = rupee(total(b, 'review'));
      $('[data-paybtn]').textContent = `Pay ${rupee(total(b, 'review'))}`;
    };

    $('#flybank').addEventListener('change', (e) => {
      b.flyBank = e.target.checked;
      refresh();
      reportAction('change-bank-offer');
    });
    $('[data-seat]').addEventListener('change', (e) => {
      b.seat = e.target.value || null;
      refresh();
      reportAction('change-seat');
    });
    $$('[data-remove]').forEach((btn) => btn.addEventListener('click', () => {
      const id = btn.dataset.remove;
      b.addons[id] = !b.addons[id];
      refresh();
      reportAction('change-addons');
    }));
    $('[data-offers]').addEventListener('change', (e) => {
      b.offersChecked = e.target.checked;
      saveBooking(b);
      reportAction('change-marketing');
    });
    $('[data-pay]').addEventListener('submit', (e) => {
      e.preventDefault();
      b.paidTotal = total(b, 'review');
      saveBooking(b);
      location.href = 'done.html';
    });
  }

  function pageDone(b) {
    const rows = priceLines(b, 'done').map((l) =>
      `<div class="row"><span class="label">${l.label}</span><span class="amt">${rupee(l.amount)}</span></div>`).join('');
    return `
      <main class="wrap narrow">
        <section class="done-card">
          <div class="done-top">
            <p class="eyebrow">Demo only: no payment taken</p>
            <h1>You would have paid ${rupee(b.paidTotal || total(b, 'done'))}</h1>
          </div>
          <div class="done-body">
            ${itinerary(b)}
            <section class="summary" aria-label="What you would have paid for">${rows}</section>
            <p class="offers-result">Marketing offers: <b>${receivesOffers(b) ? "you'll receive offers" : 'no offers'}</b></p>
            <button type="button" class="btn btn-primary btn-xl" data-again>Book again</button>
          </div>
        </section>
      </main>`;
  }

  function bindDone() {
    $('[data-again]').addEventListener('click', () => {
      localStorage.removeItem(BOOKING_KEY);
      location.href = 'index.html';
    });
  }

  // ---------------------------------------------------------------------------
  // Agent preview: runs the Dark Pattern Buster agent inside the page, for people
  // who can't install the extension. The extension itself never needs this.
  // ---------------------------------------------------------------------------

  function maybeLoadAgentPreview() {
    const params = new URLSearchParams(location.search);
    if (params.get('agent') === 'preview') sessionStorage.setItem(PREVIEW_KEY, '1');
    if (params.get('agent') === 'off') sessionStorage.removeItem(PREVIEW_KEY);
    if (sessionStorage.getItem(PREVIEW_KEY) !== '1' || window.top !== window) return;
    // Give the real extension a moment to start first; if it's running, it wins.
    setTimeout(() => {
      if (document.documentElement.hasAttribute('data-dpb')) return;
      window.DPB_PREVIEW = true;
      if (monitorDemo) window.DPB_PREVIEW_BACKEND = new URL('../', location.href).href;
      ['core', 'snapshot', 'ledger', 'rules', 'ai', 'fixer', 'overlay', 'main'].forEach((name) => {
        const s = document.createElement('script');
        s.src = `../extension/agent/${name}.js`;
        s.async = false;
        document.head.appendChild(s);
      });
    }, 400);
  }

  // ---------------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------------

  function boot() {
    const page = document.body.dataset.page;
    let b = loadBooking();
    if (page !== 'search' && !b) {
      location.href = 'index.html';
      return;
    }

    const views = {
      search: [pageSearch, bindSearch],
      seat: [pageSeat, bindSeat],
      addons: [pageAddons, bindAddons],
      passenger: [pagePassenger, bindPassenger],
      review: [pageReview, bindReview],
      done: [pageDone, bindDone]
    };
    const [render, bind] = views[page];
    const strip = page === 'search' || page === 'done' ? '' : tripStrip(b);
    document.getElementById('app').innerHTML = header(page) + strip + render(b) + footer() + demoControls();
    // Links to parts of the airline that don't exist in this demo.
    $$('[data-dead]').forEach((a) => a.addEventListener('click', (e) => e.preventDefault()));
    bind(b);
    bindDemoControls();
    maybeLoadAgentPreview();
  }

  boot();
})();
