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
  const SOFT_BLOCK_REASON = 'Yatra showed its "could not find the resource" page instead of results (often its bot check).';
  const action = (name) => Array.from(document.querySelectorAll(`[data-sentry-ui-action="${name}"]`)).find(visible);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

  function listFlights() {
    const seen = new Set();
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
      if (seen.has(id)) continue;
      seen.add(id);
      const airline = (card.querySelector('img[alt]') || {}).alt || '';
      out.push({
        id,
        label: `${airline.replace(/\s*logo$/i, '')} ${flightNo} · ${dep[0]}`.trim(),
        flightNo,
        departTime: dep[0],
        advertised: price.advertised,
        el: card,
        priceEl: price.priceEl,
        button: btn
      });
    }
    return out;
  }

  async function runResults(ctx) {
    const f = ctx.flight;
    await ctx.step('Search');
    const card = await ctx.waitFor(() => (softBlocked() ? 'blocked' : listFlights().find((c) => c.id === f.id)), 45000);
    if (card === 'blocked') return ctx.stop('needs_user', SOFT_BLOCK_REASON);
    if (!card) return ctx.stop('failed', `${f.label || f.flightNo} is no longer in the results.`);
    await ctx.keepInThisTab();
    await ctx.click(card.button);
    await ctx.step('Fare options');
    const modal = await ctx.waitFor('.fare-modal-in', 15000);
    const book = modal && (await ctx.waitFor(() => buttonText(/^book now$/i, modal), 10000));
    if (!book) return ctx.stop('failed', 'The fare options did not open.');
    // The fare Yatra highlights by default (the one advertised on the card) stays selected.
    const fare = modal.querySelector('button[aria-pressed="true"]');
    ctx.memo.fare = fare ? U.short(U.stripMoney(text(fare)).split(' ').slice(0, 3).join(' '), 30) : '';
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

  // Read the gateway until two reads 700 ms apart agree, so a total still loading is never reported.
  async function settledGateway(ctx) {
    let last = '';
    for (let i = 0; i < 20; i++) {
      const read = readGateway(ctx);
      const sig = JSON.stringify(read);
      if (read.total && sig === last) return read;
      last = sig;
      await sleep(700);
    }
    return readGateway(ctx);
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
      ctx.memo.fareChanged = true;
      await ctx.click(fareChange); // accept the new fare: the result shows it
      return 'clicked';
    }

    const review = nameReviewDialog();
    if (review) {
      const confirm = buttonText(/^confirm$/i, review);
      if (confirm) {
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
    if (firstName && !firstName.value) {
      await fillPassenger(ctx, firstName);
      return ctx.stopped ? 'done' : 'clicked';
    }

    rememberExtras(ctx);

    const stage1 = action('checkout.stage1.continue_desktop') || scopedButton(/^your trip details$/i, /^continue$/i);
    if (stage1) {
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
