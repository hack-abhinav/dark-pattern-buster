// A run starts only on a yatra:start message. No UI sends one: the look-ahead in
// lookahead/adapters/yatra.js drives Yatra, and tests/yatra/lookahead.mjs starts
// this flow directly (see docs/08-real-site-recon.md). Navigation uses Yatra's own
// controls, so the selected fare, discounts and available extras stay live.
(() => {
  'use strict';
  const p = YatraPage;
  const session = (op, fields = {}) => chrome.runtime.sendMessage({ type: 'yatra:session', op, ...fields });
  let run;
  let timer;
  let panel;
  let status;
  let cancel;
  let busy = false;
  let lastQuote;

  function display(message) {
    if (!panel) {
      panel = document.createElement('aside');
      panel.setAttribute('data-dpb-ui', '');
      panel.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:2147483647;pointer-events:none';
      const shadow = panel.attachShadow({ mode: 'closed' });
      shadow.innerHTML = '<style>section{font:14px/1.45 system-ui,sans-serif;color:#14213d;background:white;box-shadow:0 4px 20px #18203a40;border:1px solid #b5c1d2;border-radius:10px;padding:14px;max-width:320px}p{white-space:pre-line;margin:6px 0}button{font:inherit;cursor:pointer}</style><section><strong>Yatra price look-ahead</strong><p role="status"></p><button type="button">Stop look-ahead</button></section>';
      status = shadow.querySelector('p');
      cancel = shadow.querySelector('button');
      cancel.style.pointerEvents = 'auto';
      cancel.onclick = async () => {
        clearTimeout(timer);
        if (run) await session('cancel', { id: run.id });
        run = null;
        panel.remove();
        panel = null;
      };
      document.body.append(panel);
    }
    if (status.textContent !== message) status.textContent = message;
  }

  function quoteText(r) {
    const q = r.result;
    const s = r.summary;
    const lines = [r.flight + ' · ' + r.departure + ' · You Pay ' + p.money(q.total)];
    const line = (name, n) => { if (n != null) lines.push(name + '  ' + p.money(n)); };
    lines.push('', 'Checkout breakdown');
    line('Base fare', s.base);
    line('Fees & surcharges', s.fees);
    line('Selected add-ons', s.addons);
    if (s.addons == null) lines.push('Selected add-ons not itemized');
    line('  Seats', s.seats);
    line('  Meals', s.meals);
    line('  Baggage', s.baggage);
    line('Before the gateway', s.total);
    lines.push('', 'Payment details');
    line('Gateway flight price', q.flightPrice);
    line('Promo discount', q.discount == null ? null : -q.discount);
    line('Convenience fee', q.fee);
    if (q.fee == null) lines.push('Convenience fee not itemized');
    return lines.join('\n');
  }

  const sameFlight = (f) => f && f.flight === run.flight && f.departure === run.departure;
  async function act(key, button, fields = {}) {
    if (!button || run.actions.includes(key) || !p.reachable(button)) return false;
    const reply = await session('advance', { id: run.id, action: key, ...fields });
    if (!reply.ok || !run || reply.run.id !== run.id) return false;
    run = reply.run;
    if (p.reachable(button) && !p.inGateway()) button.click();
    return true;
  }

  async function step() {
    if (run.result) {
      display(quoteText(run));
      cancel.textContent = 'Dismiss quote';
      return false;
    }
    if (Date.now() >= run.expires) {
      await session('cancel', { id: run.id });
      display('This look-ahead expired. Start again from your selected fare.');
      return false;
    }

    // A gateway is always read-only, including while its price is loading.
    if (p.inGateway()) {
      display('Reading the gateway total for ' + run.flight + '…');
      if (run.phase !== 'gateway' || !sameFlight(p.gatewayFlight())) {
        display('Waiting to verify the selected flight and departure in Booking Summary.');
        return true;
      }
      const result = p.gatewayQuote();
      if (!result || result.flightPrice == null) return true;
      const signature = JSON.stringify(result);
      if (lastQuote !== signature) {
        lastQuote = signature;
        return true;
      }
      const saved = await session('finish', { id: run.id, result });
      if (!saved.ok) return false;
      run = saved.run;
      display(quoteText(run));
      cancel.textContent = 'Dismiss quote';
      return false;
    }

    if (/^(?:Challenge Validation|Access Denied|Verify you are human)\b/i.test(document.title) ||
        Array.from(document.querySelectorAll('input[autocomplete="one-time-code"],input[name*="otp" i],input[id*="otp" i],input[type=password],iframe[src*="captcha" i],iframe[title*="captcha" i],.g-recaptcha,.h-captcha')).some(p.visible) ||
        p.text(/^(?:Enter (?:the )?OTP|Verify OTP|Verify you are human|Session expired)$/i)) {
      display('Yatra is asking for verification or a new session. Look-ahead stopped.');
      await session('cancel', { id: run.id });
      return false;
    }

    if (run.phase === 'fare') {
      const fare = p.selected();
      if (!sameFlight(fare) || !fare.button) {
        display('Open Fare Options for ' + run.flight + ' at ' + run.departure + '.');
        return true;
      }
      display('Following the selected fare for ' + run.flight + '…');
      await act('book-now', fare.button, { phase: 'trip' });
      return true;
    }

    if (!p.isCheckout()) {
      const reply = await session('read');
      if (!reply.run) {
        display('Look-ahead ended.');
        return false;
      }
      run = reply.run;
      if (run.result) {
        display(quoteText(run));
        cancel.textContent = 'Dismiss quote';
        return false;
      }
      display(reply.here ? 'Waiting for checkout. If Fare Options is still open, select Book Now on Yatra.' :
        'Following the selected flight in the checkout tab. The final price will appear here too.');
      return true;
    }
    const key = p.flightKey();
    if (!key || !key.replace(/[-\s]/g, '').toUpperCase().includes(run.flight) ||
        (run.checkoutKey && key !== run.checkoutKey)) {
      display('This checkout does not match the selected itinerary. Look-ahead paused.');
      return true;
    }
    if (run.phase === 'trip') {
      if (!sameFlight(p.selected())) {
        display('Checking the flight number and departure against Your Trip Details.');
        return true;
      }
      const section = p.section(/^Your Trip Details$/i, (el) => p.control(/^Continue$/i, el));
      await act('trip-continue', section && p.control(/^Continue$/i, section), { phase: 'checkout', checkoutKey: key });
      return true;
    }

    if (run.phase === 'gateway') {
      display('Waiting for Payment Details. The look-ahead stops at the gateway.');
      const offer = p.section(/^Protect your trip$/i, (el) => p.control(/^Skip for now$/i, el));
      if (offer) await act('skip-insurance-reminder', p.control(/^Skip for now$/i, offer));
      return true;
    }

    const next = (label) => p.control(label);
    display('Following ' + run.flight + ' · ' + run.departure + ' through checkout.');
    const proceed = next(/^Proceed To Pay$/i);
    if (proceed && p.text(/^Convenience on your Trip$/i)) {
      const summary = p.fareSummary();
      if (summary?.total == null) {
        display('Waiting for the checkout fare summary.');
      } else {
        await act('open-gateway', proceed, { phase: 'gateway', summary });
      }
    } else if (p.text(/^Review Your Traveller Names$/i)) {
      if (run.actions.includes('traveller-filled')) {
        const dialog = p.section(/^Review Your Traveller Names$/i, (el) => p.control(/^Confirm$/i, el));
        if (dialog) await act('confirm-names', p.control(/^Confirm$/i, dialog));
      } else {
        display('Review the traveller names on Yatra and select Confirm to continue.');
      }
    } else if (p.text(/^Comfort on your Trip$/i) && (next(/^Skip to next section$/i) || next(/^Confirm Seats$/i))) {
      const confirm = next(/^Confirm Seats$/i);
      const leg = next(/^Continue to next Flight$/i) ? 'first-leg' : 'last-leg';
      if (confirm) {
        const button = run.suggestedSeats ? confirm : next(/^Let Me Choose$/i);
        await act('seat-suggestion-' + leg, button);
      } else {
        const nav = next(/^Continue to next Flight$/i) || next(/^Continue to Meals$/i) || next(/^Continue to Baggage$/i);
        if (nav) {
          const button = run.suggestedSeats ? nav : next(/^Skip to next section$/i) || nav;
          await act('advance-' + p.value(nav), button);
        } else {
          await act('leave-baggage', next(/^Skip to next section$/i));
        }
      }
    } else if (p.text(/^Contact Details$/i) && p.text(/^Traveller Details$/i)) {
      if (!run.actions.includes('traveller-filled')) {
        const { profile } = await session('profile', { id: run.id });
        if (!profile || !p.fillGuest(profile)) {
          display('Complete the guest fields on Yatra and confirm the traveller name. Look-ahead resumes at seats.');
          return true;
        }
        const saved = await session('advance', { id: run.id, action: 'traveller-filled' });
        if (!saved.ok) return false;
        run = saved.run;
      }
      const form = p.section(/^Contact Details$/i, (el) => p.text(/^Traveller Details$/i, el) && p.control(/^Continue$/i, el));
      if (form) await act('guest-continue', p.control(/^Continue$/i, form));
      display('Check the traveller form if Yatra requests any more details.');
    } else if (p.text(/^Secure Your Trip$/i) && p.text(/^Travel Insurance$/i)) {
      const insurance = p.section(/^Secure Your Trip$/i, (el) => p.control(/^Continue$/i, el));
      if (insurance) await act('skip-insurance', p.control(/^Continue$/i, insurance));
    } else {
      display('Waiting for a recognized Yatra booking step.');
    }
    return true;
  }

  async function tick() {
    if (busy || !run) return;
    busy = true;
    try {
      if (await step() && run) timer = setTimeout(tick, 650);
    } catch {
      display('Look-ahead paused because the checkout could not be read. You can stop and restart from the selected fare.');
    } finally {
      busy = false;
    }
  }

  async function resume(matchOpener = false) {
    // An ordinary visit to Yatra needs no page inspection.
    let identity;
    const gateway = matchOpener && p.inGateway();
    if (matchOpener) identity = gateway ? p.gatewayFlight() : p.isCheckout() && p.selected();
    const reply = await session('read', { gateway, flight: identity?.flight, departure: identity?.departure });
    if (reply.waiting) {
      timer = setTimeout(() => resume(true), 750);
    } else if (reply.run) {
      run = reply.run;
      if (reply.here || run.result) tick();
      else display('Following the selected flight in the checkout tab.');
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg.type === 'yatra:result' && msg.run.id === run?.id) {
      clearTimeout(timer);
      run = msg.run;
      display(quoteText(run));
      cancel.textContent = 'Dismiss quote';
      return;
    }
    if (msg.type === 'yatra:ended' && msg.id === run?.id) {
      clearTimeout(timer);
      run = null;
      panel?.remove();
      panel = null;
      return;
    }
    if (msg.type !== 'yatra:start') return;
    (async () => {
      const selected = p.selected();
      if (!selected) return { error: 'Open View Fares for one flight, choose a fare, or open its Your Trip Details page.' };
      if (selected.atCheckout && !p.flightKey()) return { error: 'The itinerary identifier is missing.' };
      const { flight, departure, atCheckout } = selected;
      const reply = await session('start', { flight, departure, atCheckout, suggestedSeats: !!msg.suggestedSeats, profile: msg.profile });
      if (!reply.ok) return { error: reply.error || 'Could not start look-ahead.' };
      clearTimeout(timer);
      lastQuote = null;
      run = reply.run;
      tick();
      return { started: flight + ' · ' + departure };
    })().then(respond, () => respond({ error: 'Could not read the selected fare.' }));
    return true;
  });
  resume();
})();
