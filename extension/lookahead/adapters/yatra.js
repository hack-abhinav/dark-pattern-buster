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

  // Top-level lines of the checkout's Fare Summary ("Seats ₹901", "Fee & Surcharges ₹1,741", ...).
  function fareSummaryLines() {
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

  function isPaymentGateway() {
    if (/payment|paygate|payswift|checkout-ui\/.*pay/i.test(location.pathname)) {
      if (/you pay|amount payable|payment method/i.test(text(document.body))) return true;
    }
    if (document.querySelector('input[autocomplete^="cc-"], input[name*="cardnumber" i], input[name*="vpa" i], input[name*="upi" i]')) return true;
    const heads = Array.from(document.querySelectorAll('h1, h2, h3, h4, div, span, p, li, button, [role="tab"]'))
      .filter((el) => el.childElementCount === 0 && visible(el)).map(text);
    const has = (re) => heads.some((t) => re.test(t));
    return has(/^payment (method|options)s?$/i) && has(/^you pay$|^amount payable$/i) &&
      has(/^(upi|credit card|debit card|net banking)$/i);
  }

  // Payment gateway: the site's own "You Pay" and the lines above it.
  function readGateway(ctx) {
    const read = ctx.readPriceLines();
    let total = read.total;
    let lines = read.lines;
    if (!total) {
      const label = Array.from(document.querySelectorAll('div, span, p, td, th, dt, b, strong'))
        .find((el) => el.childElementCount === 0 && /^you pay$/i.test(text(el)) && visible(el));
      let row = label;
      for (let i = 0; i < 3 && row && !U.amounts(text(row)).length; i++) row = row.parentElement;
      total = row ? U.amounts(text(row)).pop() : null;
    }
    lines = lines.filter((l) => !/you pay|total/i.test(l.label));
    // Extras the checkout listed before payment; some gateways fold them into "Total Flight Price".
    for (const extra of ctx.memo.extras || []) {
      if (!lines.some((l) => U.key(l.label) === U.key(extra.label))) lines.push({ label: extra.label + ' (in flight price)', amount: extra.amount, preselected: true });
    }
    lines = lines.map((l) => Object.assign({}, l, { preselected: l.preselected || (l.amount > 0 && EXTRA_RE.test(l.label)) }));
    return { total, lines };
  }

  function rememberExtras(ctx) {
    const extras = fareSummaryLines().filter((l) => l.amount > 0 && EXTRA_RE.test(l.label));
    if (extras.length) ctx.memo.extras = extras;
  }

  function nameReviewDialog() {
    const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], dialog[open], .fixed'))
      .filter((d) => visible(d) && /review your traveller name|traveller names?|check (the )?spelling/i.test(text(d).slice(0, 400)));
    return dialogs.length ? dialogs[dialogs.length - 1] : null;
  }

  function insuranceReminder() {
    return buttonText(/^skip for now$/i) || null;
  }

  // Passenger form, guest checkout.
  async function fillPassenger(ctx, firstName) {
    const p = ctx.profile;
    if (!p || !p.firstName || !p.email || !p.phone) {
      return ctx.stop('needs_user', 'No saved traveller profile (name, email and phone are needed). Fill the form in this tab, or save a profile first.');
    }
    const gender = /^(m|male|man)$/.test(p.gender) ? 'Male' : /^(f|female|woman)$/.test(p.gender) ? 'Female' : '';
    // Yatra only offers Male / Female. For "other" or "prefer-not-to-say" we don't guess: the user picks.
    if (!gender) return ctx.stop('needs_user', 'Yatra only offers Male or Female for gender, so I left that choice to you in this tab.');
    await ctx.step('Passenger details');

    const byPh = (re) => Array.from(document.querySelectorAll('input')).find((i) => visible(i) && re.test(i.placeholder || ''));
    const email = Array.from(document.querySelectorAll('input[type="email"]')).find(visible);
    const phone = Array.from(document.querySelectorAll('input[type="tel"]')).find(visible);
    const last = byPh(/^last name$/i);
    if (!email || !phone || !last) return ctx.stop('failed', 'The passenger form looked different from the recon notes.');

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
      buttons().find((b) => text(b) === gender);
    if (g && g.getAttribute('aria-checked') !== 'true') await ctx.click(g);
    const nationality = Array.from(document.querySelectorAll('select')).find((s) => visible(s) && Array.from(s.options).some((o) => o.value === 'IN' && /india/i.test(o.text)));
    if (nationality && p.nationality && nationality.value !== p.nationality) await ctx.fill(nationality, p.nationality);

    const cont = action('checkout.components.PassengerDetails.PassengerDetails.b6') || buttonText(/^continue$/i);
    if (!cont) return ctx.stop('failed', 'No Continue button under the passenger form.');
    return ctx.click(cont);
  }

  // One look at the checkout: do the next thing, or report that there was nothing to do.
  async function checkoutStep(ctx) {
    if (isPaymentGateway()) {
      await ctx.step('Payment');
      await new Promise((r) => setTimeout(r, 1500)); // let the summary settle
      const read = readGateway(ctx);
      if (!read.total) return ctx.stop('failed', 'Reached the payment page but could not read "You Pay".');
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

    const firstName = Array.from(document.querySelectorAll('input')).find((i) => visible(i) && /first name/i.test(i.placeholder || ''));
    if (firstName && !firstName.value) {
      await fillPassenger(ctx, firstName);
      return ctx.stopped ? 'done' : 'clicked';
    }

    rememberExtras(ctx);

    const stage1 = action('checkout.stage1.continue_desktop');
    if (stage1) {
      await ctx.step('Trip details');
      await ctx.click(stage1);
      return 'clicked';
    }
    const stage2 = Array.from(document.querySelectorAll('[data-sentry-ui-action^="checkout.stage2"]'))
      .find((el) => visible(el) && /continue/i.test(el.getAttribute('data-sentry-ui-action')) && /^continue$/i.test(text(el)));
    if (stage2) {
      await ctx.step('Secure your trip');
      await ctx.click(stage2);
      return 'clicked';
    }

    // Seats, meals, baggage, convenience: the site's own forward button. We never press "Add", "Add Now",
    // "Confirm Seats" or "Yes": whatever ends up in the price without that is what the site pre-selects.
    const forward = buttonText(/^proceed to pay(ment)?$/i) ||
      buttonText(/^continue to (next flight|meals|baggage|add-?ons|seats|payment)$/i) ||
      buttonText(/^skip to next section$/i) ||
      buttonText(/^continue$/i);
    if (forward) {
      const label = text(forward);
      await ctx.step(/proceed to pay/i.test(label) ? 'Convenience' : /meal|baggage|flight|seat/i.test(label) ? 'Seats & meals' : (ctx.memo.lastStep || 'Checkout'));
      await ctx.click(forward);
      return 'clicked';
    }
    return 'idle';
  }

  async function runCheckout(ctx) {
    await ctx.step(isPaymentGateway() ? 'Payment' : 'Trip details');
    let idleSince = Date.now();
    let lastClick = '';
    let sameClicks = 0;
    for (let i = 0; i < 60 && !ctx.stopped; i++) {
      await ctx.waitFor('body', 1000); // CAPTCHA / OTP / login check
      if (softBlocked()) return ctx.stop('needs_user', SOFT_BLOCK_REASON);
      const before = text(document.body).length + '|' + location.href;
      const outcome = await checkoutStep(ctx);
      if (outcome === 'done' || ctx.stopped) return;
      if (outcome === 'clicked') {
        idleSince = Date.now();
        sameClicks = before === lastClick ? sameClicks + 1 : 0;
        lastClick = before;
        if (sameClicks >= 4) return ctx.stop('failed', `Stuck at "${ctx.memo.lastStep || 'checkout'}": the page did not move on.`);
        await new Promise((r) => setTimeout(r, 1800));
      } else {
        if (Date.now() - idleSince > 25000) return ctx.stop('failed', 'Did not find the way forward in the checkout.');
        await new Promise((r) => setTimeout(r, 700));
      }
    }
  }

  const adapter = {
    name: 'Yatra',
    matches: (url) => /^https:\/\/(flight|secure)\.yatra\.com\//.test(url),
    listFlights: () => (location.host === 'flight.yatra.com' ? listFlights() : []),
    run: (ctx) => (location.host === 'flight.yatra.com' ? runResults(ctx) : runCheckout(ctx))
  };
  LA.adapters['flight.yatra.com'] = adapter;
  LA.adapters['secure.yatra.com'] = adapter;
})();
