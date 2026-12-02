/*
 * Look-ahead adapter: Yatra (flight.yatra.com results → secure.yatra.com checkout).
 *
 * Follows the guest walkthrough in docs/08-real-site-recon.md:
 *   results → View Fares → keep the default fare → Book Now
 *   → Your Trip Details (Continue) → Secure Your Trip (Continue, insurance not added)
 *   → passenger form (filled from the saved traveller profile) → name review (Confirm the spelling)
 *   → seats / meals / baggage (the site's own Continue buttons, nothing chosen by us)
 *   → Convenience on your Trip (Proceed To Pay) → insurance reminder (Skip for now)
 *   → payment gateway: read "You Pay" and the price lines, then stop. Nothing on that page is touched.
 *
 * Book Now opens checkout with window.open; ctx.keepInThisTab() makes it load in the look-ahead tab.
 * Login, OTP, CAPTCHA and "unusual activity" pages are caught by lookahead/core.js (needs_user).
 *
 * The heading-scoped lookups, flight checks, price reading by label and click-reachability checks come
 * from the single-fare flow on sharath/yatra-lookahead (extension/yatra/page.js). They back up the
 * data-sentry-ui-action ids and placeholders seen on the live site, which can change between builds.
 * Tested against tests/lookahead/yatra.html.
 */
(function () {
  'use strict';

  const DPB = window.DPB;
  const U = DPB.util;
  const LA = DPB.lookahead;

  const FLIGHT_NO_RE = /\b([A-Z0-9]{2})\s?-\s?(\d{1,4})\b/;
  const TIME_RE = /\b([01]\d|2[0-3]):[0-5]\d\b/;
  // Optional extras: if one of these is in the final price, we never chose it, so the site pre-selected it.
  const EXTRA_RE = /\b(seats?|meals?|baggage|bags?|insurance|secure (my|your) trip|protect|assistance|fast ?forward|donat\w*|cabs?|prime|zero cancellation|cancellation (cover|protection))\b/i;

  const text = (el) => String((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => U.visible(el) && !U.isOurs(el);
  const buttons = (root) => Array.from((root || document).querySelectorAll('button, a[href], [role="button"], input[type="button"], input[type="submit"]'))
    .filter((b) => visible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  const buttonText = (re, root) => buttons(root).find((b) => re.test(text(b) || b.value || ''));
  // Yatra serves this "not found" page instead of results when it distrusts the browser (seen with an
  // automated test browser). Treated like an "unusual activity" page: stop and hand the tab to the user.
  const SOFT_BLOCK_RE = /could not find the resource you are looking for/i;
  const softBlocked = () => SOFT_BLOCK_RE.test(text(document.body).slice(0, 600));
  const SOFT_BLOCK_REASON = 'Yatra showed its "could not find the resource" page instead of results (often its bot check). ' +
    'Reload the Yatra tab; when the flights appear, press Resume quote.';
  const action = (name) => Array.from(document.querySelectorAll(`[data-sentry-ui-action="${name}"]`)).find(visible);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  function dateIn(value, expectedYear) {
    const iso = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(value);
    if (iso) return iso[0];
    const numeric = /\b(\d{1,2})[/-](\d{1,2})[/-](20\d{2})\b/.exec(value);
    if (numeric) return [numeric[3], numeric[2].padStart(2, '0'), numeric[1].padStart(2, '0')].join('-');
    const named = Array.from(value.matchAll(/\b(\d{1,2})[ \t-]+([a-z]{3,9})(?:[ \t,-]+(20\d{2}))?\b/gi))
      .find((part) => MONTHS.includes(part[2].slice(0, 3).toLowerCase()));
    const year = named && (named[3] || expectedYear);
    return year ? [year, String(MONTHS.indexOf(named[2].slice(0, 3).toLowerCase()) + 1).padStart(2, '0'),
      named[1].padStart(2, '0')].join('-') : '';
  }

  function searchDate(year) {
    const controls = Array.from(document.querySelectorAll('input')).filter((el) =>
      visible(el) && /\bdepart(?:ure)?\b/i.test(fieldLabel(el)));
    for (const el of controls) {
      const date = dateIn(el.value, year);
      if (date) return date;
    }
    for (const [key, value] of new URLSearchParams(location.search)) {
      if (/^(?:depart(?:ure)?(?:date)?|depdate|flight_depart_date)$/i.test(key)) {
        const date = dateIn(value, year);
        if (date) return date;
      }
    }
    return '';
  }

  function partyIn(value) {
    if (/\b[1-9]\d*\s+(?:child(?:ren)?|infants?)\b|\b(?:children|infants?)\s*[:=]\s*[1-9]/i.test(value)) return -1;
    const match = /\b(\d{1,2})\s*(?:adults?|travell?ers?|passengers?)\b|\b(?:adults?|travell?ers?|passengers?)\s*[:=]\s*(\d{1,2})\b/i.exec(value);
    return match ? Number(match[1] || match[2]) : null;
  }

  function visibleSearchParty() {
    const label = leafText(/^(?:\d{1,2}\s*(?:adults?|travell?ers?|passengers?)|(?:adults?|travell?ers?|passengers?)\s*:\s*\d{1,2})(?:\b.*)?$/i);
    return label ? partyIn(text(label.closest('button, [role="button"]') || label)) : null;
  }

  // ---------------------------------------------------------------------------
  // Finding a step by its heading, and reading prices by label
  // ---------------------------------------------------------------------------

  // The first visible element whose own text matches re.
  function leafText(re, root) {
    const walker = document.createTreeWalker(root || document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const el = walker.currentNode.parentElement;
      if (re.test(walker.currentNode.data.replace(/\s+/g, ' ').trim()) && visible(el) &&
        !el.closest('script, style, textarea, select')) return el;
    }
    return null;
  }

  // The nearest box around a heading that also holds what we want. Keeps us inside one step, away from
  // repeated Continue buttons and amounts in the promo-code sidebar.
  function section(heading, contains) {
    for (let el = leafText(heading); el && el !== document.body; el = el.parentElement) {
      if (contains(el)) return el;
    }
    return null;
  }

  function scopedButton(heading, label) {
    const box = section(heading, (el) => !!buttonText(label, el));
    return box ? buttonText(label, box) : null;
  }

  // Can a person click this, or is something (a dialog, the seat suggestion) on top of it?
  function reachable(el) {
    if (!visible(el)) return false;
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!top && (el.contains(top) || U.isOurs(top));
  }

  // Yatra's first-visit quickstart guide. A fresh Incognito session (every group quote) always gets it,
  // and while it is up the results ignore clicks. Close it the way a person would, with its own
  // Skip / Got it / close control, or step through it with Next. Nothing else on the page is touched.
  const GUIDE_RE = /\b(?:quick\s*start|guide|tour|what'?s new|walk-?through|coach|onboard\w*|joyride|introjs|shepherd)\b/i;
  const GUIDE_CLOSE_RE = /^(?:skip(?:\s+(?:tour|guide|all|this|for now))?|got it!?|ok(?:ay)?(?:,?\s*got it)?|close|dismiss|no,?\s*thanks|maybe later|done|finish|let'?s go|start exploring|[×✕✖x])$/i;
  const GUIDE_NEXT_RE = /^next\b/i;

  function floating(el) {
    for (let p = el, i = 0; p && p !== document.body && i < 6; p = p.parentElement, i++) {
      if (/^(?:fixed|absolute|sticky)$/.test(getComputedStyle(p).position)) return true;
    }
    return false;
  }

  function guideControl() {
    const boxes = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open], ' +
      '[class*="guide" i], [class*="tour" i], [class*="coach" i], [class*="onboard" i], [class*="joyride" i], ' +
      '[class*="introjs" i], [class*="shepherd" i], [id*="guide" i], [id*="tour" i], ' +
      // The live one (Dec 2026): <div class="fixed inset-0 z-[200]"> "WHAT'S NEW … 20-second tour …" Skip / Next
      '[class~="fixed"], [style*="position: fixed"], [style*="position:fixed"]'))
      .filter((el) => visible(el) && !el.closest('.fare-modal-in') && floating(el) && text(el).length < 600 &&
        !buttonText(/^view fares$/i, el) &&
        GUIDE_RE.test(text(el).slice(0, 400) + ' ' + (el.getAttribute('class') || '') + ' ' + (el.id || '')));
    for (const box of boxes) {
      const controls = Array.from(box.querySelectorAll('button, [role="button"], a, [aria-label]')).filter(visible);
      const label = (c) => text(c) || c.getAttribute('aria-label') || c.getAttribute('title') || '';
      const close = controls.find((c) => GUIDE_CLOSE_RE.test(label(c).trim()) ||
        /^(?:close|skip|dismiss)\b/i.test(c.getAttribute('aria-label') || ''));
      if (close) return close;
      const next = controls.find((c) => GUIDE_NEXT_RE.test(label(c).trim()));
      if (next) return next;
    }
    return null;
  }

  // Clear the guide if it is up. Returns false only if it is still there after several tries.
  async function closeGuide(ctx) {
    for (let i = 0; i < 10; i++) {
      const control = guideControl();
      if (!control) return true;
      await ctx.click(control);
      await sleep(500);
    }
    if (!guideControl()) return true;
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    await sleep(400);
    return !guideControl();
  }

  // One fare option in the Fare Options dialog. On the live site each option is a whole column inside one
  // button: "★ YATRA SPECIAL", the struck-out price, the price, the fare's name ("Spice Saver"), then its
  // cancellation, baggage and seat rules (which also hold amounts, e.g. "INR 4,899"). Read only the top:
  // the amounts before the name, and the name itself.
  function fareInfo(btn) {
    const leaves = Array.from(btn.querySelectorAll('*')).filter((el) => !el.childElementCount && text(el));
    if (!leaves.length) {
      const amounts = U.amounts(text(btn));
      return { el: btn, name: U.stripMoney(text(btn)).replace(/\s+/g, ' ').trim(), price: amounts.length ? Math.min(...amounts) : null };
    }
    const amounts = [];
    for (const leaf of leaves) {
      const t = text(leaf);
      const money = U.amounts(t);
      if (money.length && !U.stripMoney(t).replace(/[\s,.\-]/g, '')) {
        amounts.push(...money);
        continue;
      }
      // Text above the price is a badge ("YATRA SPECIAL"); the name is the first plain text after it.
      if (!amounts.length || /^[★*☆]/.test(t) || /\d/.test(t) || t.length > 40 || !/[a-z]/i.test(t)) continue;
      return { el: btn, name: t.replace(/\s+/g, ' ').trim(), price: amounts.length ? Math.min(...amounts) : null };
    }
    return { el: btn, name: '', price: null };
  }

  const fareOptions = (modal) => Array.from(modal.querySelectorAll('button[aria-pressed]')).filter(visible).map(fareInfo)
    .filter((f) => f.name && f.price > 0);

  // Flight number and departure, e.g. { flight: '6E2150', departure: '17:10' }.
  function identity(s) {
    const no = /\b([A-Z][A-Z0-9]|[0-9][A-Z])\s*[-–]\s*(\d{2,4})\b/.exec(s) || /\b([A-Z][A-Z0-9]|[0-9][A-Z])\s+(\d{2,4})\b/.exec(s);
    const time = TIME_RE.exec(s);
    return no && time ? { flight: (no[1] + no[2]).toUpperCase(), departure: time[0] } : null;
  }
  const flightKey = (no) => String(no).replace(/[^A-Z0-9]/gi, '').toUpperCase();
  // Does this text mention our flight number and departure? (Not just the first ones: Your Trip Details
  // also shows a session timer, and Booking Summary lists every leg.)
  const mentions = (s, f) => s.replace(/[\s\-–]/g, '').toUpperCase().includes(flightKey(f.flightNo)) && s.includes(f.departTime);
  const describe = (id) => `${id.flight} at ${id.departure}`;

  // A step's own record of the flight (Your Trip Details, Booking Summary) when it names a different one.
  function otherFlight(heading, f) {
    const box = section(heading, (el) => !!identity(text(el)));
    return box && !mentions(text(box), f) ? identity(text(box)) : null;
  }

  // The smallest block that names our flight number and its departure time, wherever it sits. Yatra's newer
  // payment page has no "Booking Summary" heading, so the group check finds the flight this way.
  function blockAroundFlight(ctx) {
    const key = flightKey(ctx.flight.flightNo);
    const leaves = Array.from(document.querySelectorAll('body *')).filter((el) => !el.childElementCount && visible(el) &&
      text(el).replace(/[\s\-–]/g, '').toUpperCase().includes(key));
    for (const leaf of leaves) {
      for (let box = leaf; box && box !== document.body; box = box.parentElement) {
        const t = text(box);
        if (t.length > 1500) break;
        if (t.includes(ctx.flight.departTime)) return box;
      }
    }
    return null;
  }

  function summaryIdentity(heading, ctx, fallback) {
    const box = section(heading, (el) => !!identity(text(el))) || (fallback ? blockAroundFlight(ctx) : null);
    if (!box) return null;
    const value = text(box);
    const expected = flightKey(ctx.flight.flightNo);
    // A flight code is never followed by ":mm" (that is "T3 06:20", a terminal and a time) and is never a
    // terminal ("T1"–"T3").
    const codes = Array.from(value.matchAll(/\b([A-Z][A-Z0-9]|[0-9][A-Z])(?:\s*[-–]\s*|\s+)(\d{1,4}(?:\s*\/\s*\d{1,4})*)\b(?!\s*[:.]\d)/g))
      .filter(([, airline]) => !/^T\d$/.test(airline));
    const flights = [...new Set(codes.flatMap(([, airline, numbers]) =>
      numbers.split('/').map((number) => airline + number.trim())))];
    const ours = codes.find(([, airline, numbers]) => numbers.split('/').some((n) => airline + n.trim() === expected));
    const departure = ours && TIME_RE.exec(value.slice(ours.index + ours[0].length))?.[0];
    const date = dateIn(value, ctx.group.date.slice(0, 4));
    const count = partyIn(value);
    const why = !ours ? 'it does not name ' + ctx.flight.flightNo
      : !value.includes(ctx.flight.departTime) ? 'it shows departure ' + (departure || 'none') + ', not ' + ctx.flight.departTime
      : date && date !== ctx.group.date ? 'it shows date ' + date + ', not ' + ctx.group.date
      : count != null && count !== ctx.group.indices.length ? 'it shows ' + count + ' travellers, not ' + ctx.group.indices.length
      : '';
    return { matches: !why, why, date, count, itinerary: flights.join('/') };
  }

  // The amount on a label's own row: walk up until a box holds an amount; exactly one, or it isn't a row.
  function rowAmount(box, el) {
    for (let p = el; p && box.contains(p); p = p.parentElement) {
      const found = U.amounts(text(p));
      if (found.length) return found.length === 1 ? found[0] : null;
    }
    return null;
  }

  // Rewards and "you save" notes sit in the price boxes but don't change what you pay ("Earn ₹250 eCash",
  // "Promo FREEFLY saves ₹459", cashback, points). Their words can be split over nodes ("Earn" / "eCash").
  const NOT_A_CHARGE_RE = /\b(earn(s|ed)?|e-?cash|cash ?back|rewards?|points?|miles|coins?|you (will )?save|saves?|savings?)\b/i;

  // Every labelled amount in a price box: [{ label, amount }]. Discounts come out negative.
  function boxLines(box) {
    const lines = rawBoxLines(box);
    // A reward's amount is read once per text node: drop each piece, and any line sharing a reward's amount
    // right next to it ("Earn ₹250" then "eCash ₹250").
    return lines.filter((l, i) => !NOT_A_CHARGE_RE.test(l.label) &&
      !((lines[i - 1] && NOT_A_CHARGE_RE.test(lines[i - 1].label) && lines[i - 1].amount === l.amount) ||
        (lines[i + 1] && NOT_A_CHARGE_RE.test(lines[i + 1].label) && lines[i + 1].amount === l.amount)));
  }

  function rawBoxLines(box) {
    const out = [];
    const seen = new Set();
    const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const raw = walker.currentNode.data.replace(/\s+/g, ' ').trim();
      const el = walker.currentNode.parentElement;
      if (!/[a-z]/i.test(U.stripMoney(raw)) || !visible(el)) continue;
      // "Seat ₹413" in one text node, or a label whose amount sits elsewhere on its row.
      const own = U.amounts(raw);
      const amount = own.length === 1 ? own[0] : own.length ? null : rowAmount(box, el);
      const label = U.stripMoney(raw).replace(/^\(-\)\s*/, '');
      if (amount == null || seen.has(U.key(label))) continue;
      seen.add(U.key(label));
      out.push({ label, amount: /^\(-\)|−|discount/i.test(raw) ? -Math.abs(amount) : amount });
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Results page (flight.yatra.com)
  // ---------------------------------------------------------------------------

  function cardOf(btn) {
    let el = btn;
    for (let i = 0; i < 12 && el && el !== document.body; i++) {
      const t = text(el);
      if (FLIGHT_NO_RE.test(t) && TIME_RE.test(t)) return el;
      el = el.parentElement;
    }
    return null;
  }

  function listFlights(includeDuplicates = false) {
    const out = [];
    for (const btn of buttons().filter((b) => /^view fares$/i.test(text(b)))) {
      const card = cardOf(btn);
      if (!card) continue;
      const t = text(card);
      const no = t.match(FLIGHT_NO_RE);
      const dep = t.match(TIME_RE);
      const price = DPB.snapshot.cardAround(btn);
      if (!no || !dep || !price || !price.advertised) continue;
      const flightNo = `${no[1]}-${no[2]}`;
      const id = `${flightNo}@${dep[0]}`;
      const times = t.match(new RegExp(TIME_RE.source, 'g'));
      const stops = t.match(/\b(?:non[- ]?stop|\d+\s*stops?)\b/i);
      const groupKey = times.length >= 2 ? [id, times[1], stops?.[0].toLowerCase().replace(/[\s-]+/g, '') || ''].join('|') : '';
      const airline = (card.querySelector('img[alt]') || {}).alt || '';
      out.push({
        id,
        label: `${airline.replace(/\s*logo$/i, '')} ${flightNo} · ${dep[0]}`.trim(),
        flightNo,
        departTime: dep[0],
        groupKey,
        advertised: price.advertised,
        el: card,
        priceEl: price.priceEl,
        button: btn
      });
    }
    if (includeDuplicates) return out;
    const unique = new Map();
    for (const flight of out) {
      const first = unique.get(flight.id);
      if (!first) unique.set(flight.id, flight);
      else if (first.groupKey === flight.groupKey) first.groupKey = '';
    }
    return [...unique.values()];
  }

  async function runResults(ctx) {
    const f = ctx.flight;
    await ctx.step('Search');
    // Quote sessions get Yatra's newer results page, which only renders flights as you scroll, and may word
    // the stops differently from the shopper's own tab. So scroll while looking, compare keys loosely, and
    // accept the one card with this flight number and departure when the key differs.
    const sameKey = (a, b) => String(a).toLowerCase().replace(/[\s-]+/g, '') === String(b).toLowerCase().replace(/[\s-]+/g, '');
    let lastScroll = 0;
    const findCard = () => {
      if (softBlocked()) return 'blocked';
      if (guideControl()) return 'guide';
      let found = null;
      if (!ctx.group) found = listFlights().find((c) => c.id === f.id);
      else {
        const all = listFlights(true);
        const byKey = all.filter((c) => c.groupKey && sameKey(c.groupKey, f.groupKey));
        const byId = all.filter((c) => c.id === f.id);
        found = byKey.length === 1 ? byKey[0] : !byKey.length && byId.length === 1 ? byId[0] : null;
      }
      if (!found && ctx.group && Date.now() - lastScroll > 1200) {
        lastScroll = Date.now();
        const bottom = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
        window.scrollTo({ top: bottom ? 0 : window.scrollY + Math.round(window.innerHeight * 0.85), behavior: 'instant' });
      }
      return found;
    };
    const deadline = Date.now() + (ctx.group ? 40000 : 45000);
    let card = null;
    for (let tries = 0; tries < 6; tries++) {
      card = await ctx.waitFor(findCard, Math.max(1000, deadline - Date.now()));
      if (card !== 'guide') break;
      if (!(await closeGuide(ctx))) return ctx.stop('needs_user', 'Close Yatra\'s quickstart guide in the quote tab, then resume.');
      card = null;
    }
    if (card === 'guide') card = null;
    if (card === 'blocked') return ctx.stop('needs_user', SOFT_BLOCK_REASON);
    if (!card) return ctx.stop(ctx.group ? 'needs_user' : 'failed', ctx.group
      ? f.flightNo + ' at ' + f.departTime + ' is missing. Search for ' + ctx.group.indices.length +
        ' adults on ' + ctx.group.date + ', then resume.'
      : (f.label || f.flightNo) + ' is no longer in the results.');
    if (ctx.group) {
      const count = visibleSearchParty();
      const date = searchDate(ctx.group.date.slice(0, 4));
      if ((count != null && count !== ctx.group.indices.length) || (date && date !== ctx.group.date)) {
        return ctx.stop('needs_user', 'Set Yatra to ' + ctx.group.indices.length +
          ' adults and departure ' + ctx.group.date + ', search again, then resume from the comparison.');
      }
      ctx.memo.groupDate = date === ctx.group.date;
      ctx.memo.groupCount = count;
    }
    await ctx.keepInThisTab();
    const openModal = ctx.group && Array.from(document.querySelectorAll('.fare-modal-in')).some(visible);
    if (!openModal) {
      await closeGuide(ctx);
      await ctx.click(card.button);
    }
    await ctx.step('Fare options');
    let modal = await ctx.waitFor('.fare-modal-in', openModal ? 15000 : 6000);
    if (!modal && !openModal && guideControl() && (await closeGuide(ctx)) && card.button.isConnected) {
      // The guide (or a late step of it) swallowed the click: try once more now that it is gone.
      await ctx.click(card.button);
      modal = await ctx.waitFor('.fare-modal-in', 12000);
    } else if (!modal && !openModal) {
      modal = await ctx.waitFor('.fare-modal-in', 9000);
    }
    const book = modal && (await ctx.waitFor(() => buttonText(/^book now$/i, modal), 10000));
    if (!book) return ctx.stop(ctx.group ? 'needs_user' : 'failed', 'Open the fare options for the selected flight, then resume.');
    // A single look-ahead keeps the fare Yatra highlights by default (the one advertised on the card).
    // A group comparison picks the cheapest fare for Together, then that same fare for every solo quote.
    let fare = modal.querySelector('button[aria-pressed="true"]');
    if (ctx.group) {
      const options = fareOptions(modal);
      const want = ctx.group.fare
        ? options.find((o) => o.name === ctx.group.fare)
        : options.reduce((best, o) => (!best || o.price < best.price ? o : best), null);
      if (!want) {
        return ctx.stop('needs_user', ctx.group.fare
          ? 'Yatra did not offer the ' + ctx.group.fare + ' fare that Together used. Select it, then resume.'
          : 'Could not read the fare options for the chosen flight. Select the cheapest fare, then resume.');
      }
      if (want.el.getAttribute('aria-pressed') !== 'true') {
        await ctx.click(want.el);
        await ctx.waitFor(() => want.el.getAttribute('aria-pressed') === 'true', 5000);
        if (want.el.getAttribute('aria-pressed') !== 'true') {
          return ctx.stop('needs_user', 'Select the ' + want.name + ' fare, then resume before selecting Book Now.');
        }
      }
      fare = want.el;
      ctx.memo.groupFare = want.name;
    }
    ctx.memo.fare = fare ? U.short(ctx.memo.groupFare || U.stripMoney(text(fare)).split(' ').slice(0, 3).join(' '), 30) : '';
    await ctx.step('Fare options');
    await ctx.click(book);
    // Checkout loads in this tab (window.open is redirected). The next page runs this adapter again.
  }

  // ---------------------------------------------------------------------------
  // Checkout (secure.yatra.com): one single-page app with stages, then the payment gateway
  // ---------------------------------------------------------------------------

  // The checkout's Fare Summary by label ("Seat ₹413", "Fee & Surcharges ₹2,440", ...). The older reading,
  // lines rendered as buttons, stays as the fallback.
  function fareSummaryLines() {
    const box = section(/^fare summary$/i, (el) => !!leafText(/^total amount\b/i, el));
    const lines = box ? boxLines(box) : [];
    return lines.length ? lines : fareSummaryButtons();
  }

  function fareSummaryButtons() {
    const head = Array.from(document.querySelectorAll('h1, h2, h3, h4, div, span, p'))
      .find((el) => el.childElementCount === 0 && /^fare summary$/i.test(text(el)) && visible(el));
    if (!head) return [];
    let box = head.parentElement;
    for (let i = 0; i < 4 && box && !/total amount/i.test(text(box)); i++) box = box.parentElement;
    if (!box) return [];
    return buttons(box).map((b) => {
      const t = text(b);
      const amounts = U.amounts(t);
      if (amounts.length !== 1) return null;
      return { label: U.stripMoney(t).replace(/\(-\)/g, '').trim(), amount: /\(-\)|−|-\s*₹/.test(t) ? -amounts[0] : amounts[0] };
    }).filter((l) => l && l.label);
  }

  // The gateway's own Payment Details box, the one that holds "You Pay" (not a bank offer elsewhere).
  const paymentDetails = () => section(/^payment details$/i, (el) => !!leafText(/^you pay\b/i, el));

  function isPaymentGateway() {
    if (/payment|paygate|payswift|checkout-ui\/.*pay/i.test(location.pathname)) {
      if (/you pay|amount payable|payment method/i.test(text(document.body))) return true;
    }
    if (document.querySelector('input[autocomplete^="cc-"], input[name*="cardnumber" i], input[name*="vpa" i], input[name*="upi" i]')) return true;
    if (paymentDetails() && leafText(/^payment method$/i)) return true;
    const heads = Array.from(document.querySelectorAll('h1, h2, h3, h4, div, span, p, li, button, [role="tab"]'))
      .filter((el) => el.childElementCount === 0 && visible(el)).map(text);
    const has = (re) => heads.some((t) => re.test(t));
    return has(/^payment (method|options)s?$/i) && has(/^you pay$|^amount payable$/i) &&
      has(/^(upi|credit card|debit card|net banking)$/i);
  }

  // Payment gateway: "You Pay" and the lines in Payment Details. Without that box, falls back to the
  // generic price reader, then to the first "You Pay" on the page. With it, waits for its own total
  // (a bank offer elsewhere can show its own "You Pay").
  function readGateway(ctx) {
    let total = null;
    let lines = [];
    const box = paymentDetails();
    if (box) {
      lines = boxLines(box);
      const pay = lines.find((l) => /^you pay\b/i.test(l.label));
      total = pay ? Math.abs(pay.amount) : null;
    }
    if (!total && !box) {
      const read = ctx.readPriceLines();
      total = read.total;
      lines = read.lines;
    }
    if (!total && !box) {
      const label = Array.from(document.querySelectorAll('div, span, p, td, th, dt, b, strong'))
        .find((el) => el.childElementCount === 0 && /^you pay$/i.test(text(el)) && visible(el));
      let row = label;
      for (let i = 0; i < 3 && row && !U.amounts(text(row)).length; i++) row = row.parentElement;
      total = row ? U.amounts(text(row)).pop() : null;
    }
    // Drop only the final total ("You Pay", "Total Amount"), not lines like "Total Flight Price ₹10,082",
    // which is the fare itself and belongs in the price breakup.
    lines = lines.filter((l) => !/^you pay\b/i.test(l.label) && !/^(grand )?total( amount| payable)?$/i.test(l.label.trim()));
    // Extras the checkout listed before payment; some gateways fold them into "Total Flight Price".
    for (const extra of ctx.memo.extras || []) {
      if (!lines.some((l) => U.key(l.label) === U.key(extra.label))) lines.push({ label: extra.label + ' (in flight price)', amount: extra.amount, preselected: true });
    }
    lines = lines.map((l) => Object.assign({}, l, { preselected: l.preselected || (l.amount > 0 && EXTRA_RE.test(l.label)) }));
    return { total, lines };
  }

  // The group quote's You Pay, only when this payment page is clearly the same flight, date, fare and party.
  // Otherwise { reason } says which check failed (flight, date and counts only; never traveller details).
  function readGroupGateway(ctx) {
    // The payment page's own record of the flight: its Booking Summary, or any block naming our flight and time.
    const summary = summaryIdentity(/^booking summary$/i, ctx, true);
    if (summary && !summary.matches) return { reason: 'The payment page\'s flight details do not match: ' + summary.why + '.' };
    if (!summary) {
      // No flight shown here at all: rely on Trip Details, checked earlier in this same tab.
      if (!ctx.memo.groupItinerary) {
        return { reason: 'Could not confirm the flight: neither Trip Details nor the payment page showed ' + ctx.flight.flightNo + '.' };
      }
    }
    // One itinerary source for every quote, so Together and the solo quotes compare like with like.
    const itinerary = ctx.memo.groupItinerary || summary.itinerary;
    if (ctx.group.itinerary && ctx.group.itinerary !== itinerary) {
      return { reason: 'This quote\'s itinerary (' + itinerary + ') differs from Together\'s (' + ctx.group.itinerary + ').' };
    }
    if (!summary?.date && !ctx.memo.groupDate) return { reason: 'Could not confirm the departure date ' + ctx.group.date + ' on Yatra.' };
    if (!ctx.memo.groupProfilesVerified) return { reason: 'The selected travellers were not confirmed on Yatra\'s forms.' };
    if (!ctx.memo.groupFare) return { reason: 'The chosen fare option was not recorded.' };

    const box = paymentDetails();
    let total = null;
    if (box) {
      const label = leafText(/^you pay(?:\s*:|\s*(?:₹|INR|Rs\.?))?$/i, box) ||
        leafText(/^you pay\s*:?\s*(?:₹|INR|Rs\.?)\s*[\d,.]+$/i, box);
      for (let row = label, depth = 0; row && row !== box && depth < 4 && total == null; row = row.parentElement, depth++) {
        const amounts = U.amounts(text(row));
        if (amounts.length > 1) break;
        if (amounts.length === 1 && amounts[0] > 0 && /^you pay\b/i.test(text(row))) total = amounts[0];
      }
    }
    // The single look-ahead's reader, proven on the live payment page (e.g. "You Pay ₹31,234 incl. taxes").
    if (total == null) total = readGateway(ctx).total || null;
    if (!(total > 0)) return { reason: 'Could not read Yatra\'s You Pay amount in INR on the payment page.' };
    return { total, quote: {
      count: ctx.group.indices.length, date: ctx.group.date, flight: ctx.flight.id,
      fare: ctx.memo.groupFare, itinerary, currency: 'INR'
    } };
  }

  // Read the gateway until two reads 700 ms apart agree, so a total still loading is never reported.
  async function settledGateway(ctx) {
    const readPrice = ctx.group ? readGroupGateway : readGateway;
    let last = '';
    for (let i = 0; i < 20; i++) {
      const read = readPrice(ctx);
      const sig = JSON.stringify(read);
      if (read.total && sig === last) return read;
      last = sig;
      await sleep(700);
    }
    if (ctx.group) {
      const read = readPrice(ctx);
      return read.total ? { reason: 'Yatra\'s You Pay amount kept changing.' } : read;
    }
    return readPrice(ctx);
  }

  function rememberExtras(ctx) {
    const extras = fareSummaryLines().filter((l) => l.amount > 0 && EXTRA_RE.test(l.label));
    if (extras.length) ctx.memo.extras = extras;
  }

  function nameReviewDialog() {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open], .fixed'))
      .filter((d) => visible(d) && /review your traveller name|traveller names?|check (the )?spelling/i.test(text(d).slice(0, 400)));
    if (dialogs.length) return dialogs[dialogs.length - 1];
    return section(/^review your traveller names?$/i, (el) => !!buttonText(/^confirm$/i, el));
  }

  // The second insurance offer ("Protect your trip"). Only its own Skip for now, never one elsewhere.
  function insuranceReminder() {
    const scoped = scopedButton(/^protect your trip$/i, /^skip for now$/i);
    if (scoped) return scoped;
    const dialog = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open]'))
      .find((d) => visible(d) && buttonText(/^skip for now$/i, d));
    return dialog ? buttonText(/^skip for now$/i, dialog) : null;
  }

  // A form field by its visible label ("Email Address *"), for when placeholders change.
  const TEXT_INPUT = 'input:not([type]), input[type="text"]';
  const fieldLabel = (el) => [el.getAttribute('aria-label'), el.placeholder, ...Array.from(el.labels || [], text)]
    .filter(Boolean).join(' ');
  function field(label, types) {
    const el = leafText(label);
    if (!el) return null;
    const linked = el.closest('label') && el.closest('label').control;
    if (linked && linked.matches(types) && visible(linked)) return linked;
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const inputs = Array.from(p.querySelectorAll(types)).filter(visible);
      if (inputs.length) return inputs.length === 1 ? inputs[0] : null;
    }
    return null;
  }
  const byPlaceholder = (re) => Array.from(document.querySelectorAll('input')).find((i) => visible(i) && re.test(i.placeholder || ''));
  const firstNameField = () => byPlaceholder(/first name/i) || field(/^first name(\s*(&|and)\s*middle name)?\s*\*?$/i, TEXT_INPUT);

  // The Fare Summary at the passenger form, before seats, meals or other extras: what a fresh "twin"
  // browser (no traveller details) can also reach, so twin and user are compared at the same point.
  // Prices only, read before anything is typed.
  function passengerCheckpoint() {
    const lines = fareSummaryLines();
    const totalLine = lines.find((l) => /^total amount\b/i.test(l.label));
    const rest = lines.filter((l) => l !== totalLine && !/total/i.test(l.label));
    const total = totalLine ? Math.abs(totalLine.amount) : rest.reduce((s, l) => s + l.amount, 0);
    return total > 0 ? { step: 'Passenger form', total, lines: rest.map((l) => ({ label: l.label, amount: l.amount })) } : null;
  }

  // Passenger form, guest checkout.
  async function fillPassenger(ctx, firstName) {
    const checkpoint = passengerCheckpoint();
    if (checkpoint) ctx.memo.checkpoint = checkpoint;
    const p = ctx.profile;
    if (!p || !p.firstName || !p.email || !p.phone) {
      return ctx.stop('needs_user', 'No saved traveller profile (name, email and phone are needed). Fill the form in this tab, or save a profile first.',
        checkpoint ? { total: checkpoint.total, lines: checkpoint.lines } : undefined);
    }
    const gender = /^(m|male|man)$/.test(p.gender) ? 'Male' : /^(f|female|woman)$/.test(p.gender) ? 'Female' : '';
    // Yatra only offers Male / Female. For "other" or "prefer-not-to-say" we don't guess: the user picks.
    if (!gender) return ctx.stop('needs_user', 'Yatra only offers Male or Female for gender, so I left that choice to you in this tab.');
    await ctx.step('Passenger details');

    const email = Array.from(document.querySelectorAll('input[type="email"]')).find(visible) ||
      field(/^email( address)?\s*\*?$/i, 'input:not([type]), input[type="email"], input[type="text"]');
    const phone = Array.from(document.querySelectorAll('input[type="tel"]')).find(visible) ||
      field(/^(phone|mobile)( number)?\s*\*?$/i, 'input:not([type]), input[type="tel"], input[type="text"], input[type="number"]');
    const last = byPlaceholder(/^last name$/i) || field(/^last name\s*\*?$/i, TEXT_INPUT);
    // Four different, editable fields, or we fill none of them.
    const fields = [email, phone, last, firstName];
    if (fields.some((f) => !f || f.disabled || f.readOnly) || new Set(fields).size !== fields.length) {
      return ctx.stop('failed', 'The passenger form looked different from the recon notes.');
    }

    let local = p.phone.replace(/^\+/, '');
    const code = (p.countryCode || '+91').replace(/[^\d]/g, '');
    if (local.length > 10 && local.startsWith(code)) local = local.slice(code.length);
    const codeSelect = phone.closest('div') && phone.parentElement.parentElement.querySelector('select');
    if (codeSelect) await ctx.fill(codeSelect, '+' + code);

    await ctx.fill(email, p.email);
    await ctx.fill(phone, local);
    await ctx.fill(firstName, [p.firstName, p.middleName].filter(Boolean).join(' '));
    if (p.lastName) await ctx.fill(last, p.lastName);
    const g = buttons().find((b) => b.getAttribute('role') === 'radio' && text(b) === gender) ||
      buttons().find((b) => text(b) === gender) ||
      Array.from(document.querySelectorAll('label')).find((l) => visible(l) && text(l) === gender);
    if (g && g.getAttribute('aria-checked') !== 'true') await ctx.click(g);
    const nationality = Array.from(document.querySelectorAll('select')).find((s) => visible(s) && Array.from(s.options).some((o) => o.value === 'IN' && /india/i.test(o.text)));
    if (nationality && p.nationality && nationality.value !== p.nationality) await ctx.fill(nationality, p.nationality);

    const cont = action('checkout.components.PassengerDetails.PassengerDetails.b6') ||
      scopedButton(/^contact details$/i, /^continue$/i) || buttonText(/^continue$/i);
    if (!cont) return ctx.stop('failed', 'No Continue button under the passenger form.');
    return ctx.click(cont);
  }

  const NAME_FIRST = /\bfirst name\b/i;
  const NAME_LAST = /\blast name\b/i;
  const BIRTH_DATE = /\b(?:date of birth|birth date|dob)\b/i;
  const editable = (el) => visible(el) && !el.disabled && !el.readOnly;
  const nameKey = (name) => String(name).trim().toLowerCase().replace(/\s+/g, ' ');
  const genderChecked = (el) => {
    const input = el.matches('input') ? el : el.control || el.querySelector('input[type="radio"]');
    return !!(input && input.checked) || el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-pressed') === 'true' ||
      /(?:^|[\s_-])(?:active|selected|checked)(?:$|[\s_-])/i.test(el.getAttribute('class') || '');
  };
  const genderOf = (profile) => (/^(?:m|male|man)$/i.test(profile.gender || '') ? 'male'
    : /^(?:f|female|woman)$/i.test(profile.gender || '') ? 'female' : '');
  const fullName = (profile) => [profile.firstName, profile.middleName, profile.lastName].filter(Boolean).join(' ');

  // One form per selected traveller, in order. Returns { forms } or { problem } that says what did not fit.
  function groupPassengerForms(ctx) {
    const names = (re, root = document) => Array.from(root.querySelectorAll(TEXT_INPUT))
      .filter((el) => editable(el) && re.test(fieldLabel(el)));
    const firstNames = names(NAME_FIRST);
    if (firstNames.length !== ctx.profiles.length || names(NAME_LAST).length !== firstNames.length) {
      return { problem: 'Yatra shows ' + firstNames.length + ' traveller form' + (firstNames.length === 1 ? '' : 's') +
        ' but ' + ctx.profiles.length + ' travellers were selected. Check the traveller count, then resume.' };
    }
    const forms = [];
    for (const [i, first] of firstNames.entries()) {
      const profile = ctx.profiles[i];
      const want = genderOf(profile);
      if (!want) {
        return { problem: 'Yatra only offers Male or Female, so choose the gender for ' + fullName(profile) + ' in the quote tab, then resume.' };
      }
      let form = null;
      for (let box = first.parentElement; box && box !== document.body && !form; box = box.parentElement) {
        if (names(NAME_FIRST, box).length > 1) break;
        const last = names(NAME_LAST, box)[0];
        // Radio buttons, labelled radios, or plain Male / Female buttons (as the single look-ahead accepts).
        const gender = Array.from(box.querySelectorAll('[role="radio"], label:has(input[type="radio"]), input[type="radio"] + label, button'))
          .filter(visible).find((el) => nameKey(el.getAttribute('aria-label') || text(el)) === want);
        if (!last || !gender) continue;
        const dob = Array.from(box.querySelectorAll('input')).find((el) => editable(el) && BIRTH_DATE.test(fieldLabel(el)));
        const birth = !dob ? '' : dob.type === 'date' ? profile.dob
          : /dd\/mm\/yyyy/i.test(dob.placeholder || '') ? String(profile.dob || '').split('-').reverse().join('/') : '';
        if (dob && !birth) {
          return { problem: 'Enter the date of birth for ' + fullName(profile) + ' in the quote tab, then resume.' };
        }
        // Yatra's newer form may ask for a title too: Mr for male, Ms for female (adults).
        const titleRe = want === 'male' ? /^mr\.?$/i : /^ms\.?$/i;
        const titleSelect = Array.from(box.querySelectorAll('select')).find((el) => editable(el) &&
          Array.from(el.options).some((o) => /^mr\.?$/i.test(o.text.trim())));
        const titleChoice = titleSelect ? null : Array.from(box.querySelectorAll('[role="radio"], button, label'))
          .filter(visible).find((el) => titleRe.test(text(el)));
        form = { profile, first, last, gender, dob, birth, titleSelect, titleChoice, title: want === 'male' ? 'Mr' : 'Ms' };
      }
      if (!form) return { problem: 'Could not find the last name and gender fields for traveller ' + (i + 1) + '. Fill them in the quote tab, then resume.' };
      forms.push(form);
    }
    if (new Set(forms.map((form) => form.last)).size !== forms.length) {
      return { problem: 'The traveller forms share fields. Fill them in the quote tab, then resume.' };
    }
    return { forms };
  }

  // What Yatra says is wrong with the traveller form: its visible validation messages and the labels of
  // required fields still empty. Labels and Yatra's own messages only; never the values typed in.
  function formProblems() {
    const out = new Set();
    const ERROR_RE = /\b(?:required|please (?:enter|select|provide|fill|choose)|invalid|enter (?:a )?valid|must be|cannot be (?:empty|blank)|mandatory|not valid)\b/i;
    for (const el of document.querySelectorAll('body *')) {
      if (el.childElementCount || !visible(el) || el.matches('label, button, option') || el.closest('button, option')) continue;
      const t = text(el);
      if (t.length > 3 && t.length < 120 && ERROR_RE.test(t) && !/\*$/.test(t)) out.add(t);
    }
    for (const el of document.querySelectorAll('input, select, textarea')) {
      if (!editable(el) || el.type === 'hidden' || el.type === 'checkbox' || el.type === 'radio') continue;
      const empty = el.tagName === 'SELECT' ? !el.value : !String(el.value || '').trim();
      if (empty && (el.required || el.getAttribute('aria-required') === 'true' || el.getAttribute('aria-invalid') === 'true')) {
        // The label's own words only: not the options of a select, nor a message placed inside the label.
        const own = el.labels?.[0] ? Array.from(el.labels[0].childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent).join(' ') : '';
        const label = (el.getAttribute('aria-label') || own || el.placeholder || '').replace(/\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
        if (label) out.add(label + ' is empty');
      }
    }
    return [...out].slice(0, 4);
  }

  async function fillGroupPassengers(ctx) {
    // This page load already pressed Continue once and the form is still here: say why instead of retrying.
    if (ctx.groupFormTries >= 1) {
      // Give a slow page time to move on (or to open the name review) before judging the form.
      for (let i = 0; i < 6; i++) {
        if (!firstNameField() || nameReviewDialog() || isPaymentGateway()) return 'clicked';
        await sleep(800);
      }
      const problems = formProblems();
      if (problems.length || ctx.groupFormTries >= 2) {
        return ctx.stop('needs_user', problems.length
          ? 'Yatra did not accept the traveller form: ' + problems.join('; ') + '. Fix it in the quote tab, then resume.'
          : 'Yatra did not move on from the traveller form and showed no message. Check the form in the quote tab, press Continue, then resume.');
      }
    }
    // On some loads the traveller form shows before "Your Trip Details" was confirmed: read the itinerary here.
    if (!ctx.memo.groupItinerary) {
      const summary = summaryIdentity(/^your trip details$/i, ctx, true);
      if (summary?.matches) {
        ctx.memo.groupItinerary = summary.itinerary;
        ctx.memo.groupDate ||= summary.date === ctx.group.date;
        ctx.memo.groupCount = summary.count ?? ctx.memo.groupCount;
      }
    }
    const { forms, problem } = groupPassengerForms(ctx);
    if (problem) return ctx.stop('needs_user', problem);

    // The booking's contact email and phone: the Contact Details section's own, else the first ones on the
    // page. Optional per-traveller email or phone boxes stay empty.
    const contactBox = section(/^contact details$/i, (el) => !!el.querySelector('input[type="email"], input[type="tel"]'));
    const contact = (type) => Array.from((contactBox || document).querySelectorAll('input[type="' + type + '"]')).find(editable);
    const email = contact('email') || field(/^email( address)?\s*\*?$/i, TEXT_INPUT);
    const phone = contact('tel') || field(/^(phone|mobile)( number)?\s*\*?$/i, TEXT_INPUT + ', input[type="number"]');
    const lastField = forms[forms.length - 1].last;
    const cont = action('checkout.components.PassengerDetails.PassengerDetails.b6') ||
      scopedButton(/^contact details$/i, /^continue$/i) ||
      buttons().find((b) => /^continue$/i.test(text(b)) && (lastField.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
    if (!email || !editable(email) || !phone || !editable(phone) || email === phone) {
      return ctx.stop('needs_user', 'Could not find the contact email and phone fields. Fill them in the quote tab, then resume.');
    }
    if (!cont) return ctx.stop('needs_user', 'Could not find Continue under the traveller details. Press it in the quote tab, then resume.');

    const lead = ctx.profiles[0];
    const code = lead.countryCode.replace(/\D/g, '');
    let local = lead.phone.replace(/\D/g, '');
    if (local.length > 10 && local.startsWith(code)) local = local.slice(code.length);
    const codeSelect = phone.parentElement?.parentElement?.querySelector('select');
    if (codeSelect && Array.from(codeSelect.options).some((option) => option.value === '+' + code)) {
      await ctx.fill(codeSelect, '+' + code);
    }
    if (email.value !== lead.email) await ctx.fill(email, lead.email);
    if (phone.value.replace(/\D/g, '') !== local) await ctx.fill(phone, local);
    for (const { profile, first, last, gender, dob, birth, titleSelect, titleChoice, title } of forms) {
      if (titleSelect && !new RegExp('^' + title + '\\.?$', 'i').test(titleSelect.selectedOptions[0]?.text.trim() || '')) {
        await ctx.fill(titleSelect, title);
      } else if (titleChoice && !genderChecked(titleChoice)) {
        await ctx.click(titleChoice);
      }
      await ctx.fill(first, [profile.firstName, profile.middleName].filter(Boolean).join(' '));
      await ctx.fill(last, profile.lastName);
      if (!genderChecked(gender)) await ctx.click(gender);
      if (dob) await ctx.fill(dob, birth);
    }
    await sleep(300);
    const wrong = forms.find(({ profile, first, last, gender, dob, birth }) =>
      nameKey(first.value) !== nameKey([profile.firstName, profile.middleName].filter(Boolean).join(' ')) ||
      nameKey(last.value) !== nameKey(profile.lastName) || !genderChecked(gender) || (dob && dob.value !== birth));
    if (wrong) {
      const part = nameKey(wrong.first.value) !== nameKey([wrong.profile.firstName, wrong.profile.middleName].filter(Boolean).join(' ')) ||
        nameKey(wrong.last.value) !== nameKey(wrong.profile.lastName) ? 'name' : !genderChecked(wrong.gender) ? 'gender' : 'date of birth';
      return ctx.stop('needs_user', 'Yatra did not keep the ' + part + ' for ' + fullName(wrong.profile) +
        '. Fix it in the quote tab, then resume.');
    }
    ctx.memo.groupProfilesVerified = true;
    await ctx.step('Passenger details');
    ctx.groupFormTries = (ctx.groupFormTries || 0) + 1;
    return ctx.click(cont);
  }

  function reviewHasProfiles(review, profiles) {
    const displayed = Array.from(review.querySelectorAll('*')).filter((el) => !el.childElementCount && visible(el)).map((el) => nameKey(text(el)));
    const counts = new Map();
    for (const p of profiles) {
      const name = nameKey([p.firstName, p.middleName, p.lastName].filter(Boolean).join(' '));
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    return [...counts].every(([name, count]) => displayed.filter((label) => label === name).length === count);
  }

  // Click the way forward, if a person could. When something covers it, decline Yatra's seat
  // suggestion ("Let Me Choose"); never "Confirm Seats". Otherwise wait for the page to clear.
  async function goForward(ctx, el, stepName) {
    if (!reachable(el)) {
      const decline = buttonText(/^let me choose$/i);
      if (decline && reachable(decline)) {
        await ctx.click(decline);
        return 'clicked';
      }
      return 'idle';
    }
    await ctx.step(stepName);
    await ctx.click(el);
    return 'clicked';
  }

  // One look at the checkout: do the next thing, or report that there was nothing to do.
  async function checkoutStep(ctx) {
    if (isPaymentGateway()) {
      await ctx.step('Payment');
      const read = await settledGateway(ctx);
      if (ctx.group && !read.total) {
        return ctx.stop('failed', read.reason || 'Could not confirm the same flight, fare and travellers with a stable INR You Pay amount.');
      }
      if (!read.total) return ctx.stop('failed', 'Reached the payment page but could not read "You Pay".');
      const other = otherFlight(/^booking summary$/i, ctx.flight);
      if (other) {
        await ctx.stop('failed', `The payment page is for ${describe(other)}, not the flight we followed.`);
        return 'done';
      }
      await ctx.stop('ok', '', read);
      return 'done';
    }

    const fareChange = action('checkout.components.FareChangeNotification.b2');
    if (fareChange) {
      if (ctx.group) return ctx.stop('needs_user', 'Yatra changed the price. Review it in the quote tab, then resume.');
      ctx.memo.fareChanged = true;
      await ctx.click(fareChange); // accept the new fare: the result shows it
      return 'clicked';
    }

    const review = nameReviewDialog();
    if (review) {
      const confirm = buttonText(/^confirm$/i, review);
      if (confirm) {
        if (ctx.group && !ctx.memo.groupProfilesVerified) {
          if (!ctx.memo.groupDate || !ctx.memo.groupItinerary || ctx.memo.groupCount !== ctx.profiles.length ||
              !reviewHasProfiles(review, ctx.profiles)) {
            return ctx.stop('failed', 'Could not confirm the selected travellers in Yatra’s name review.');
          }
          ctx.memo.groupProfilesVerified = true;
        }
        await ctx.step('Review names');
        await ctx.click(confirm);
        return 'clicked';
      }
    }

    const skipInsurance = insuranceReminder();
    if (skipInsurance) {
      await ctx.click(skipInsurance);
      return 'clicked';
    }

    const firstName = firstNameField();
    if (ctx.group && firstName) {
      await fillGroupPassengers(ctx);
      return ctx.stopped ? 'done' : 'clicked';
    }
    if (firstName && !firstName.value) {
      await fillPassenger(ctx, firstName);
      return ctx.stopped ? 'done' : 'clicked';
    }

    rememberExtras(ctx);

    const stage1 = action('checkout.stage1.continue_desktop') || scopedButton(/^your trip details$/i, /^continue$/i);
    if (stage1) {
      if (ctx.group) {
        const summary = summaryIdentity(/^your trip details$/i, ctx);
        // Together's itinerary is compared on the payment page (same layout there); here, our flight, time,
        // date and party must match.
        if (!summary?.matches) {
          return ctx.stop('failed', 'Your Trip Details does not match the selected flight' + (summary?.why ? ': ' + summary.why : '') + '.');
        }
        ctx.memo.groupDate ||= summary.date === ctx.group.date;
        ctx.memo.groupCount = summary.count ?? ctx.memo.groupCount;
        ctx.memo.groupItinerary = summary.itinerary;
        if (!ctx.memo.groupDate) return ctx.stop('failed', 'Could not confirm the departure date in Yatra.');
      }
      const other = otherFlight(/^your trip details$/i, ctx.flight);
      if (other) {
        await ctx.stop('failed', `Checkout opened ${describe(other)}, not the flight we followed.`);
        return 'done';
      }
      return goForward(ctx, stage1, 'Trip details');
    }
    const stage2 = Array.from(document.querySelectorAll('[data-sentry-ui-action^="checkout.stage2"]'))
      .find((el) => visible(el) && /continue/i.test(el.getAttribute('data-sentry-ui-action')) && /^continue$/i.test(text(el))) ||
      scopedButton(/^secure your trip$/i, /^continue$/i);
    if (stage2) return goForward(ctx, stage2, 'Secure your trip');

    // Seats, meals, baggage, convenience: the site's own forward button. We never press "Add", "Add Now",
    // "Confirm Seats" or "Yes": whatever ends up in the price without that is what the site pre-selects.
    const forward = buttonText(/^proceed to pay(ment)?$/i) ||
      buttonText(/^continue to (next flight|meals|baggage|add-?ons|seats|payment)$/i) ||
      buttonText(/^skip to next section$/i) ||
      buttonText(/^continue$/i);
    if (forward) {
      const label = text(forward);
      return goForward(ctx, forward, /proceed to pay/i.test(label) ? 'Convenience' : /meal|baggage|flight|seat/i.test(label) ? 'Seats & meals' : (ctx.memo.lastStep || 'Checkout'));
    }
    return 'idle';
  }

  // Checkout keeps one itinerary id (flightIdCSV) from Your Trip Details to payment. If it changes,
  // the site has swapped the itinerary under us.
  function sameItinerary(ctx) {
    const key = new URLSearchParams(location.search).get('flightIdCSV');
    if (!key) return true;
    if (ctx.memo.checkoutKey && ctx.memo.checkoutKey !== key) return false;
    ctx.memo.checkoutKey = key;
    return true;
  }

  async function runCheckout(ctx) {
    await ctx.step(isPaymentGateway() ? 'Payment' : 'Trip details');
    let idleSince = Date.now();
    let lastClick = '';
    let sameClicks = 0;
    for (let i = 0; i < 60 && !ctx.stopped; i++) {
      await ctx.waitFor('body', 1000); // CAPTCHA / OTP / login check
      if (softBlocked()) return ctx.stop('needs_user', SOFT_BLOCK_REASON);
      if (!sameItinerary(ctx)) return ctx.stop('failed', 'Checkout switched to a different itinerary.');
      const before = text(document.body).length + '|' + location.href;
      const outcome = await checkoutStep(ctx);
      if (outcome === 'done' || ctx.stopped) return;
      if (outcome === 'clicked') {
        idleSince = Date.now();
        sameClicks = before === lastClick ? sameClicks + 1 : 0;
        lastClick = before;
        if (sameClicks >= 4) return ctx.stop('failed', `Stuck at "${ctx.memo.lastStep || 'checkout'}": the page did not move on.`);
        await sleep(1800);
      } else {
        if (Date.now() - idleSince > 25000) return ctx.stop('failed', 'Did not find the way forward in the checkout (or something covered it).');
        await sleep(700);
      }
    }
  }

  const adapter = {
    name: 'Yatra',
    usesProfile: true, // fills the passenger form from the saved Traveller Profile
    matches: (url) => /^https:\/\/(flight|secure)\.yatra\.com\//.test(url),
    listFlights: () => (location.host === 'flight.yatra.com' ? listFlights() : []),
    searchDate,
    // Departure airport for delay data, from the search URL (…/trigger?…&origin=DEL&destination=BOM…).
    origin: () => {
      const q = new URLSearchParams(location.search);
      const code = (q.get('origin') || q.get('from') || '').trim().toUpperCase();
      return /^[A-Z]{3}$/.test(code) ? code : '';
    },
    destination: () => {
      const q = new URLSearchParams(location.search);
      const code = (q.get('destination') || q.get('to') || '').trim().toUpperCase();
      return /^[A-Z]{3}$/.test(code) ? code : '';
    },
    run: (ctx) => (location.host === 'flight.yatra.com' ? runResults(ctx) : runCheckout(ctx))
  };
  LA.adapters['flight.yatra.com'] = adapter;
  LA.adapters['secure.yatra.com'] = adapter;
})();
