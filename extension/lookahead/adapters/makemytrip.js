/*
 * Look-ahead adapter: MakeMyTrip (www.makemytrip.com results and review → payments.makemytrip.com).
 *
 * Follows the guest walkthrough in docs/09-makemytrip-recon.md:
 *   results → VIEW PRICES → keep the first fare (the one advertised on the card) → BOOK NOW
 *   → Complete your booking (/flight/reviewDetails, one page that changes in place):
 *       traveller form (filled from the saved traveller profile), Trip Secure answered "No",
 *       the required "Confirm and save billing details" box ticked, CONTINUE
 *     → "It seems you haven't opted for …" upsells: "I'll pass this time"
 *     → seats, meals, baggage, add-ons: the site's own CONTINUE, nothing chosen by us
 *       (never "YES, PLEASE" on the suggested seat, never "ADD")
 *     → PROCEED TO PAY → "Review Trip Details": Confirm & continue
 *   → payments.makemytrip.com/checkout: read "Total Due" and its rows (Fare, Convenience Fee …), then
 *     stop. Nothing on that page is touched.
 *
 * BOOK NOW opens checkout with window.open; ctx.keepInThisTab() makes it load in the look-ahead tab.
 * Login, OTP, CAPTCHA and "unusual activity" pages are caught by lookahead/core.js (needs_user).
 *
 * MakeMyTrip quirks this handles:
 *   - the results list is virtualised: only cards near the screen exist, so the walk scrolls to find
 *     the flight it was asked for;
 *   - traveller fields keep a value only on blur (core.js fill() sends focusout for that);
 *   - date of birth (asked for some airlines) is three react-select dropdowns: Date, Month, Year.
 * Tested against tests/lookahead/makemytrip.html.
 */
(function () {
  'use strict';

  const DPB = window.DPB;
  const U = DPB.util;
  const LA = DPB.lookahead;

  const FLIGHT_NO_RE = /\b([A-Z0-9]{2})\s?-\s?(\d{1,4})\b/;
  const TIME_RE = /\b([01]\d|2[0-3]):[0-5]\d\b/;
  // Optional extras: if one of these is in the final price, we never chose it, so the site pre-selected it.
  const EXTRA_RE = /\b(seats?|meals?|baggage|bags?|insurance|trip ?secure|secure (my|your) trip|protect(ion)?|assistance|zero cancellation|free date change|flexi ?fly|delay protection|donat\w*|cabs?|price drop)\b/i;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const text = (el) => String((el && (el.innerText || el.textContent)) || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => U.visible(el) && !U.isOurs(el);
  // Every link counts, with or without an address: "Confirm & continue" on the trip review is an <a> with none.
  const buttons = (root) => Array.from((root || document).querySelectorAll('button, a, [role="button"], input[type="button"], input[type="submit"]'))
    .filter((b) => visible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true');
  const buttonText = (re, root) => buttons(root).find((b) => re.test(text(b) || b.value || ''));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // MakeMyTrip answers an automated browser (navigator.webdriver, as in the twin shopper's throwaway
  // Chrome) with a blank page that says only "200-OK". Treated like an "unusual activity" page: stop and
  // say so. Never try to get around it.
  const softBlocked = () => /^200[- ]?ok$/i.test(text(document.body));
  const SOFT_BLOCK_REASON = 'MakeMyTrip showed a blank "200-OK" page instead of results (its bot check, seen with automated browsers).';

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

  // Can a person click this, or is something (a dialog, the seat suggestion) on top of it?
  function reachable(el) {
    if (!visible(el)) return false;
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!top && (el.contains(top) || U.isOurs(top));
  }

  const flightKey = (no) => String(no).replace(/[^A-Z0-9]/gi, '').toUpperCase();
  // "07:45" → "7:45 AM", how the payment page writes it.
  function twelveHour(hhmm) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
    if (!m) return '';
    const h = Number(m[1]);
    return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
  }

  // ---------------------------------------------------------------------------
  // Results page (www.makemytrip.com/flight/search)
  // ---------------------------------------------------------------------------

  function cardOf(btn) {
    const row = btn.closest('.flightCard__mainRow, .flightCard');
    if (row) return row;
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
    for (const btn of buttons().filter((b) => /^view prices$/i.test(text(b)) || b.matches('.flightCard__viewFares'))) {
      const card = cardOf(btn);
      if (!card) continue;
      const sub = card.querySelector('.flightCard__airlineSub');
      const no = text(sub || card).match(FLIGHT_NO_RE);
      const timeEl = card.querySelector('.flightCard__time');
      const dep = text(timeEl || card).match(TIME_RE);
      const priceEl = card.querySelector('.fareBlock__fareValue');
      const price = priceEl ? { advertised: U.amounts(text(priceEl))[0], priceEl } : DPB.snapshot.cardAround(btn);
      if (!no || !dep || !price || !price.advertised) continue;
      const flightNo = `${no[1]}-${no[2]}`;
      const id = `${flightNo}@${dep[0]}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const airline = text(card.querySelector('.flightCard__airlineHeading'));
      out.push({
        id,
        label: `${airline} ${flightNo} · ${dep[0]}`.trim(),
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

  // Only cards near the screen exist. Scroll down a screen at a time (back to the top once at the
  // bottom) until the flight turns up. Called by ctx.waitFor every 250 ms; scrolls at most every 700 ms.
  let lastScroll = 0;
  function findCard(id) {
    const card = listFlights().find((c) => c.id === id);
    if (card || Date.now() - lastScroll < 700) return card || null;
    lastScroll = Date.now();
    const bottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 50;
    window.scrollTo({ top: bottom ? 0 : window.scrollY + window.innerHeight * 0.8, behavior: 'instant' });
    // A tab nobody is looking at gets no scroll event (Chrome fires it while drawing the page, which a
    // hidden tab skips), so the list would never render the next cards. Send it ourselves.
    document.dispatchEvent(new Event('scroll', { bubbles: true }));
    return null;
  }

  // The fare options a card opens in place: each has a price and its own BOOK NOW. The first one is the
  // fare the card advertises.
  function fareOptions(card) {
    for (let box = card.el; box && box !== document.body; box = box.parentElement) {
      const books = buttons(box).filter((b) => /^book now$/i.test(text(b)));
      if (books.length) return books;
    }
    return [];
  }

  async function runResults(ctx) {
    const f = ctx.flight;
    await ctx.step('Search');
    const card = await ctx.waitFor(() => (softBlocked() ? 'blocked' : findCard(f.id)), 45000);
    if (card === 'blocked') return ctx.stop('needs_user', SOFT_BLOCK_REASON);
    if (!card) return ctx.stop('failed', `${f.label || f.flightNo} is no longer in the results.`);
    await ctx.keepInThisTab();
    await ctx.click(card.button);
    await ctx.step('Fare options');
    const book = await ctx.waitFor(() => {
      const fresh = listFlights().find((c) => c.id === f.id) || card;
      return fareOptions(fresh)[0] || null;
    }, 15000);
    if (!book) return ctx.stop('failed', 'The fare options did not open.');
    // The fare's own box: its name (VALUE, SAVER …) and price. Its "Add Price Drop Protection" box stays unticked.
    let fareBox = book;
    for (let i = 0; i < 8 && fareBox.parentElement && !U.amounts(text(fareBox)).length; i++) fareBox = fareBox.parentElement;
    while (fareBox.parentElement && !/per adult/i.test(text(fareBox))) fareBox = fareBox.parentElement;
    const name = /per adult\s+([A-Z][A-Z ]{2,30}?)(?=\s+[A-Z][a-z]|\s*$)/.exec(text(fareBox));
    ctx.memo.fare = name ? U.short(name[1].trim(), 30) : '';
    await ctx.click(book);
    // Checkout loads in this tab (window.open is redirected). The next page runs this adapter again.
  }

  // ---------------------------------------------------------------------------
  // Review page (www.makemytrip.com/flight/reviewDetails): one page that changes in place
  // ---------------------------------------------------------------------------

  // Fare Summary: [{ label, amount }] plus its Total Amount.
  function fareSummary() {
    const box = document.querySelector('section.fareSummary') ||
      (() => {
        for (let el = leafText(/^fare summary$/i); el && el !== document.body; el = el.parentElement) {
          if (leafText(/^total amount$/i, el)) return el;
        }
        return null;
      })();
    if (!box) return null;
    const lines = [];
    const rows = box.querySelectorAll('[data-test="component-fare_row"], .fareRow');
    for (const row of rows) {
      const label = text(row.querySelector('[data-test="component-title"], .fareHeader')) || U.stripMoney(text(row));
      const amounts = U.amounts(text(row));
      if (!label || amounts.length !== 1) continue;
      const amount = /discount|coupon|−|\(-\)|-\s*₹/i.test(text(row)) ? -amounts[0] : amounts[0];
      if (!lines.some((l) => U.key(l.label) === U.key(label))) lines.push({ label, amount });
    }
    const totalLine = lines.find((l) => /^total amount$/i.test(l.label));
    const total = totalLine ? Math.abs(totalLine.amount) : U.amounts(text(box.querySelector('[data-test="component-tot_fare"]'))).pop();
    return { total: total || null, lines: lines.filter((l) => l !== totalLine) };
  }

  function rememberExtras(ctx) {
    const s = fareSummary();
    const extras = s ? s.lines.filter((l) => l.amount > 0 && EXTRA_RE.test(l.label)) : [];
    if (extras.length) ctx.memo.extras = extras;
  }

  // MakeMyTrip's popups: overlays that cover the page.
  const overlays = () => Array.from(document.querySelectorAll('.commonOverlay, [role="dialog"], [aria-modal="true"], dialog[open]'))
    .filter((d) => visible(d) && text(d).length > 10);

  const DECLINE_RE = /^(i'?ll pass( this time)?|no,? thanks|not now|maybe later|skip( for now)?|no,? i('|’)?ll (pass|skip)|continue without\b.*)$/i;
  const FARE_CHANGE_RE = /fare (has )?(been )?(changed|increased|revised|updated)|price (has )?(been )?(changed|increased|revised)/i;

  // The traveller form: the box that holds both name fields.
  const firstNameField = () => Array.from(document.querySelectorAll('input')).find((i) => visible(i) && /^first (&|and) middle name$/i.test(i.placeholder || ''));
  const byPlaceholder = (re, root) => Array.from((root || document).querySelectorAll('input')).find((i) => visible(i) && re.test(i.placeholder || ''));
  // This adult's whole card: names and gender are one row, and Country Code, Nationality and Date of
  // birth are rows below it, so take the widest box that still holds only this one name field (saved
  // travellers' forms hide on the same page) and not the contact block's Mobile No.
  function travellerBox(first) {
    let box = null;
    for (let el = first.parentElement; el && el !== document.body; el = el.parentElement) {
      const names = Array.from(el.querySelectorAll('input')).filter((i) => /^first (&|and) middle name$/i.test(i.placeholder || ''));
      if (names.length > 1 || byPlaceholder(/^mobile no$/i, el)) break;
      if (byPlaceholder(/^last name$/i, el) && el.querySelector('input[type="radio"]')) box = el;
    }
    return box;
  }

  // Choose an option in a react-select dropdown: type it, then Enter picks the first match.
  async function pick(ctx, input, value) {
    if (!input || ctx.stopped) return false;
    input.scrollIntoView({ block: 'center' });
    input.focus({ preventScroll: true });
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(value));
    input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: String(value) }));
    await sleep(400);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    await sleep(300);
    return true;
  }

  // The react-select whose placeholder or shown value is `name` ("Date", "Month", "Year").
  function dropdown(root, name) {
    const inputs = Array.from(root.querySelectorAll('input[id^="react-select-"]'));
    for (const input of inputs) {
      let box = input;
      for (let i = 0; i < 6 && box.parentElement && box.parentElement !== root; i++) {
        box = box.parentElement;
        if (/control|container/i.test(String(box.className))) break;
      }
      const shown = text(box);
      if (new RegExp('^' + name + '$', 'i').test(shown)) return input;
    }
    return null;
  }

  // What a react-select shows now (its value, or its placeholder when empty).
  function shownValue(input, root) {
    let box = input;
    for (let i = 0; i < 6 && box.parentElement && box.parentElement !== root; i++) {
      box = box.parentElement;
      if (/control|container/i.test(String(box.className))) break;
    }
    return text(box);
  }

  // Profile nationality ("IN") → the country name MakeMyTrip lists ("India").
  function countryName(code) {
    const c = String(code || '').trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(c)) return c ? String(code).trim() : '';
    try {
      return new Intl.DisplayNames(['en'], { type: 'region' }).of(c) || '';
    } catch (e) {
      return c === 'IN' ? 'India' : '';
    }
  }

  // An empty, see-through layer over the page that only waits for a click outside a field (MakeMyTrip
  // leaves one after the Email field, for its email suggestions). A person clicks anywhere to close it.
  // Grey or labelled overlays (loading screens, dialogs) are not this: those are waited for or handled.
  function clickCatcher(el) {
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      const s = getComputedStyle(p);
      if (s.position !== 'fixed') continue;
      const r = p.getBoundingClientRect();
      const bg = s.backgroundColor;
      const clear = bg === 'transparent' || /rgba\(.*,\s*0\)$/.test(bg);
      return clear && !text(p) && !p.querySelector('button, a[href], input') && r.width > innerWidth * 0.5 && r.height > innerHeight * 0.5 ? p : null;
    }
    return null;
  }

  // The Fare Summary at the traveller form, before seats, meals or other extras: what a fresh "twin"
  // browser (no traveller details) can also reach, so twin and user are compared at the same point.
  // Prices only, read before anything is typed.
  function travellerCheckpoint() {
    const s = fareSummary();
    if (!s) return null;
    const total = s.total || s.lines.reduce((sum, l) => sum + l.amount, 0);
    return total > 0 ? { step: 'Traveller details', total, lines: s.lines.map((l) => ({ label: l.label, amount: l.amount })) } : null;
  }

  function noProfile(ctx) {
    const cp = ctx.memo.checkpoint;
    return ctx.stop('needs_user', 'No saved traveller profile (name, email and phone are needed). Fill the form in this tab, or save a profile first.',
      cp ? { total: cp.total, lines: cp.lines } : undefined);
  }

  // Traveller form, guest checkout. One adult, from the saved profile.
  async function fillTraveller(ctx, first) {
    const p = ctx.profile;
    if (!p || !p.firstName || !p.email || !p.phone) return noProfile(ctx);
    const gender = /^(m|male|man)$/.test(p.gender) ? 'MALE' : /^(f|female|woman)$/.test(p.gender) ? 'FEMALE' : '';
    // MakeMyTrip only offers Male / Female. For "other" or "prefer-not-to-say" we don't guess: the user picks.
    if (!gender) return ctx.stop('needs_user', 'MakeMyTrip only offers Male or Female for gender, so I left that choice to you in this tab.');
    const box = travellerBox(first);
    const last = byPlaceholder(/^last name$/i, box || document);
    // The contact block ("Booking details will be sent to"): its Mobile No and Email have no "(Optional)".
    const phone = byPlaceholder(/^mobile no$/i);
    const email = byPlaceholder(/^email$/i);
    const fields = [first, last, phone, email];
    if (!box || fields.some((f) => !f || f.disabled || f.readOnly) || new Set(fields).size !== fields.length) {
      return ctx.stop('failed', 'The traveller form looked different from the recon notes.');
    }
    const radio = box.querySelector(`input[type="radio"][value="${gender}"]`);
    if (!radio) return ctx.stop('failed', 'The traveller form has no Male / Female choice.');
    // Date of birth, asked for some airlines.
    const askDob = !!leafText(/^date of birth$/i, box);
    const dob = /^(\d{4})-(\d{2})-(\d{2})$/.exec(p.dob || '');
    if (askDob && !dob) return ctx.stop('needs_user', 'This airline needs a date of birth and the saved profile has none. Fill it in this tab.');
    await ctx.step('Traveller details');

    await ctx.click((radio.id && document.querySelector(`label[for="${CSS.escape(radio.id)}"]`)) || radio.closest('label') || radio);
    await ctx.fill(first, [p.firstName, p.middleName].filter(Boolean).join(' '));
    if (p.lastName) await ctx.fill(last, p.lastName);
    // Nationality, required for some airlines (Alliance Air). Empty, it shows its own name as placeholder.
    const nationality = dropdown(box, 'Nationality');
    if (nationality) {
      const name = countryName(p.nationality || 'IN');
      if (!name || !(await pick(ctx, nationality, name)) || /^nationality$/i.test(shownValue(nationality, box))) {
        return ctx.stop('needs_user', 'Could not pick your nationality on MakeMyTrip. Choose it in this tab.');
      }
    }
    if (askDob) {
      // Days are listed "01" … "31". Numbers are compared as numbers ("02" is 2), names ignoring case.
      const want = [['Date', dob[3]], ['Month', MONTHS[Number(dob[2]) - 1]], ['Year', dob[1]]];
      const same = (a, b) => (/^\d+$/.test(a) && /^\d+$/.test(b) ? Number(a) === Number(b) : a.toLowerCase() === b.toLowerCase());
      for (const [label, value] of want) {
        const input = dropdown(box, label);
        if (!input || !(await pick(ctx, input, value)) || !same(shownValue(input, box), value)) {
          return ctx.stop('needs_user', 'Could not pick the date of birth on MakeMyTrip. Choose it in this tab.');
        }
      }
    }

    let local = p.phone.replace(/^\+/, '');
    const code = (p.countryCode || '+91').replace(/[^\d]/g, '');
    if (local.length > 10 && local.startsWith(code)) local = local.slice(code.length);
    if (code !== '91') {
      // The contact Country Code dropdown shows "India(91)"; type the code to pick another.
      let codeBox = phone;
      for (let i = 0; i < 6 && codeBox && !codeBox.querySelector('input[id^="react-select-"]'); i++) codeBox = codeBox.parentElement;
      const codeInput = codeBox && codeBox.querySelector('input[id^="react-select-"]');
      if (!codeInput) return ctx.stop('needs_user', `Could not set the country code +${code}. Fill the contact details in this tab.`);
      await pick(ctx, codeInput, `(${code})`);
    }
    await ctx.fill(phone, local);
    await ctx.fill(email, p.email);
    ctx.memo.travellerFilled = true;
    return null;
  }

  // Trip Secure: answer "No". MakeMyTrip asks for an answer before it lets you go on.
  async function declineTripSecure(ctx) {
    const no = Array.from(document.querySelectorAll('label')).find((l) => visible(l) && /^no,? i will book without trip secure\.?$/i.test(text(l)));
    if (!no) return false;
    const group = no.parentElement && no.parentElement.parentElement;
    const answered = group && Array.from(group.querySelectorAll('input[type="radio"]')).some((r) => r.checked);
    if (answered) return false;
    await ctx.click(no);
    return true;
  }

  // "Confirm and save billing details to your profile": MakeMyTrip won't continue without it.
  async function confirmBilling(ctx) {
    const box = document.getElementById('cb_gst_info') ||
      (() => {
        const label = leafText(/^confirm and save billing details to your profile$/i);
        const wrap = label && label.closest('.checkboxWithLblWpr, label, div');
        return wrap && wrap.querySelector('input[type="checkbox"]');
      })();
    if (!box || box.checked || !visible(box.closest('.checkboxWithLblWpr') || box.parentElement)) return false;
    await ctx.click(box.closest('label') || box);
    return true;
  }

  // Which part of the page the CONTINUE button belongs to, for the progress shown on the results page.
  function stageName() {
    if (firstNameField()) return 'Traveller details';
    const tab = Array.from(document.querySelectorAll('[class*="active" i]'))
      .find((e) => visible(e) && /^(seats|meals|baggage)$/i.test(text(e)));
    if (tab || leafText(/^seats$/i)) return 'Seats & meals';
    return 'Add-ons';
  }

  // Click the way forward, if a person could. When something covers it, decline MakeMyTrip's seat
  // suggestion ("No, Let Me Choose"); never "YES, PLEASE". Otherwise wait for the page to clear.
  async function goForward(ctx, el, stepName) {
    if (!reachable(el)) {
      const r = el.getBoundingClientRect();
      const catcher = clickCatcher(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
      if (catcher) {
        await ctx.click(catcher);
        return 'clicked';
      }
      const decline = buttonText(/^no,? let me choose$/i) || leafText(/^no,? let me choose$/i);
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

  // One look at the review page: do the next thing, or report that there was nothing to do.
  async function reviewStep(ctx) {
    const f = ctx.flight;
    if (!ctx.memo.checkedTrip) {
      const trip = document.querySelector('#JOURNEY_SECTION, .flightDetailBlk');
      if (trip && TIME_RE.test(text(trip))) {
        const t = text(trip).replace(/[\s\-–]/g, '').toUpperCase();
        if (!t.includes(flightKey(f.flightNo)) || !text(trip).includes(f.departTime)) {
          await ctx.stop('failed', `Checkout opened a different flight, not ${f.flightNo} at ${f.departTime}.`);
          return 'done';
        }
        ctx.memo.checkedTrip = true;
      }
    }

    for (const d of overlays().reverse()) {
      const t = text(d);
      if (/review trip details/i.test(t)) {
        // The last check before payment: our flight's departure must be on it.
        if (!t.includes(f.departTime) && !t.includes(twelveHour(f.departTime))) {
          await ctx.stop('failed', `The trip review is not for ${f.flightNo} at ${f.departTime}.`);
          return 'done';
        }
        const ok = buttonText(/^confirm (&|and) continue$/i, d);
        if (ok) {
          await ctx.step('Review details');
          await ctx.click(ok);
          return 'clicked';
        }
      }
      if (FARE_CHANGE_RE.test(t)) {
        const ok = buttonText(/^(continue|ok(ay)?|proceed|yes,? continue|continue booking)$/i, d);
        if (ok) {
          ctx.memo.fareChanged = true;
          await ctx.click(ok); // accept the new fare: the result shows it
          return 'clicked';
        }
      }
      const no = buttonText(DECLINE_RE, d);
      if (no) {
        await ctx.click(no);
        return 'clicked';
      }
    }

    const first = firstNameField();
    if (first && !first.value) {
      if (!ctx.memo.checkpoint) {
        const cp = travellerCheckpoint();
        if (cp) ctx.memo.checkpoint = cp;
      }
      await fillTraveller(ctx, first);
      return ctx.stopped ? 'done' : 'clicked';
    }
    const add = buttonText(/^\+?\s*add new adult$/i);
    if (add && !ctx.memo.travellerFilled && !first) {
      if (!ctx.memo.checkpoint) {
        const cp = travellerCheckpoint();
        if (cp) ctx.memo.checkpoint = cp;
      }
      if (!ctx.profile) {
        await noProfile(ctx);
        return 'done';
      }
      await ctx.click(add);
      return 'clicked';
    }
    if (await declineTripSecure(ctx)) return 'clicked';
    if (await confirmBilling(ctx)) return 'clicked';

    rememberExtras(ctx);

    // The site's own forward button. We never press "YES, PLEASE", "ADD" or "Add Now": whatever ends up in
    // the price without that is what the site pre-selects.
    const pay = buttonText(/^proceed to pay(ment)?$/i);
    if (pay) return goForward(ctx, pay, 'Add-ons');
    const cont = buttonText(/^continue$/i);
    if (cont) return goForward(ctx, cont, stageName());
    return 'idle';
  }

  // ---------------------------------------------------------------------------
  // Payment page (payments.makemytrip.com/checkout)
  // ---------------------------------------------------------------------------

  const isPayment = () => location.host === 'payments.makemytrip.com' || !!document.querySelector('[data-testid="fare-summary-total-due-amount"]');

  // "Total Due" and its rows (Fare, Convenience Fee, …). Falls back to the label "Total Due" and the
  // amounts in its box when the test ids are gone.
  function readPayment(ctx) {
    let total = U.amounts(text(document.querySelector('[data-testid="fare-summary-total-due-amount"]'))).pop() || null;
    let lines = Array.from(document.querySelectorAll('[data-testid="fare-summary-breakup-row"]')).filter(visible).map((row) => ({
      label: text(row.querySelector('[data-testid="fare-summary-breakup-title"]')) || U.stripMoney(text(row)),
      amount: U.amounts(text(row.querySelector('[data-testid="fare-summary-breakup-amount"]') || row))[0]
    })).filter((l) => l.label && typeof l.amount === 'number');
    if (!total) {
      const label = leafText(/^total due$/i);
      let box = label;
      for (let i = 0; i < 8 && box && !/fee|fare/i.test(U.stripMoney(text(box)).replace(/total due/i, '')); i++) box = box.parentElement;
      if (box) {
        const row = label.parentElement;
        total = U.amounts(text(row)).pop() || null;
        lines = [];
        const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
          const t = walker.currentNode.data.replace(/\s+/g, ' ').trim();
          const el = walker.currentNode.parentElement;
          if (!/[a-z]/i.test(t) || /^total due$/i.test(t) || !visible(el)) continue;
          for (let p = el; p && box.contains(p) && p !== box; p = p.parentElement) {
            const a = U.amounts(text(p));
            if (a.length) {
              if (a.length === 1) lines.push({ label: U.stripMoney(t), amount: a[0] });
              break;
            }
          }
        }
      }
    }
    lines = lines.map((l) => (/discount|coupon|offer applied/i.test(l.label) ? Object.assign({}, l, { amount: -Math.abs(l.amount) }) : l));
    // Extras the review page listed before payment; the payment page may fold them into "Fare".
    for (const extra of ctx.memo.extras || []) {
      if (!lines.some((l) => U.key(l.label) === U.key(extra.label))) lines.push({ label: extra.label + ' (in fare)', amount: extra.amount, preselected: true });
    }
    lines = lines.map((l) => Object.assign({}, l, { preselected: l.preselected || (l.amount > 0 && EXTRA_RE.test(l.label)) }));
    return { total, lines };
  }

  // Read until two reads 700 ms apart agree, so a total still loading is never reported.
  async function settledPayment(ctx) {
    let last = '';
    for (let i = 0; i < 20; i++) {
      await ctx.waitFor('body', 1000); // CAPTCHA / OTP / login check
      const read = readPayment(ctx);
      const sig = JSON.stringify(read);
      if (read.total && sig === last) return read;
      last = sig;
      await sleep(700);
    }
    return readPayment(ctx);
  }

  async function runPayment(ctx) {
    await ctx.step('Payment');
    const read = await settledPayment(ctx);
    if (!read.total) return ctx.stop('failed', 'Reached the payment page but could not read "Total Due".');
    // The trip card at the top shows the departure as "7:45 AM".
    const page = text(document.body);
    const times = page.match(/\b\d{1,2}:\d{2}\s?[AP]M\b/gi) || [];
    if (times.length && !page.includes(twelveHour(ctx.flight.departTime)) && !page.includes(ctx.flight.departTime)) {
      return ctx.stop('failed', `The payment page is for a flight at ${times[0]}, not ${ctx.flight.flightNo} at ${ctx.flight.departTime}.`);
    }
    return ctx.stop('ok', '', read);
  }

  async function runReview(ctx) {
    await ctx.step(ctx.memo.lastStep && ctx.memo.lastStep !== 'Fare options' ? ctx.memo.lastStep : 'Traveller details');
    let idleSince = Date.now();
    let lastClick = '';
    let sameClicks = 0;
    for (let i = 0; i < 80 && !ctx.stopped; i++) {
      await ctx.waitFor('body', 1000); // CAPTCHA / OTP / login check
      if (softBlocked()) return ctx.stop('needs_user', SOFT_BLOCK_REASON);
      if (isPayment()) return runPayment(ctx);
      const before = text(document.body).length + '|' + (ctx.memo.lastStep || '') + '|' + location.href;
      const outcome = await reviewStep(ctx);
      if (outcome === 'done' || ctx.stopped) return;
      if (outcome === 'clicked') {
        idleSince = Date.now();
        sameClicks = before === lastClick ? sameClicks + 1 : 0;
        lastClick = before;
        if (sameClicks >= 4) return ctx.stop('failed', `Stuck at "${ctx.memo.lastStep || 'checkout'}": the page did not move on.`);
        await sleep(1500);
      } else {
        if (Date.now() - idleSince > 25000) return ctx.stop('failed', 'Did not find the way forward in the checkout (or something covered it).');
        await sleep(700);
      }
    }
  }

  // Search URL: /flight/search?itinerary=DEL-BOM-15/12/2026&tripType=O&paxType=A-1_C-0_I-0…
  const leg = (i) => {
    const it = (new URLSearchParams(location.search).get('itinerary') || '').split('_')[0].split('-');
    const code = String(it[i] || '').trim().toUpperCase();
    return /^[A-Z]{3}$/.test(code) ? code : '';
  };

  const adapter = {
    name: 'MakeMyTrip',
    usesProfile: true, // fills the traveller form from the saved Traveller Profile
    matches: (url) => /^https:\/\/(www\.makemytrip\.com\/flight\/(search|reviewDetails)|payments\.makemytrip\.com\/)/.test(url),
    listFlights: () => (/^\/flight\/search/.test(location.pathname) && location.host === 'www.makemytrip.com' ? listFlights() : []),
    origin: () => leg(0),
    destination: () => leg(1),
    run: (ctx) => {
      if (location.host === 'payments.makemytrip.com') return runPayment(ctx);
      if (/^\/flight\/reviewDetails/.test(location.pathname)) return runReview(ctx);
      return runResults(ctx);
    }
  };
  LA.adapters['www.makemytrip.com'] = adapter;
  LA.adapters['payments.makemytrip.com'] = adapter;
})();
