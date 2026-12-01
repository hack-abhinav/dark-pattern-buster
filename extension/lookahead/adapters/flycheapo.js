/*
 * Look-ahead adapter: FlyCheapo, the fictional demo airline (demo-site/).
 *
 * Pages: index.html (results) → seat.html → addons.html → passenger.html → review.html (payment).
 * Clicks through keeping every default (so a pre-selected seat or pre-ticked insurance stays in), fills
 * the passenger page with fictional details (FlyCheapo asks for them and discards them), and stops on
 * review.html without touching the payment form or the Pay button.
 */
(function () {
  'use strict';

  const DPB = window.DPB;
  const U = DPB.util;
  const LA = DPB.lookahead;

  // FlyCheapo says "Use fictional details for this demo", so the saved profile is never used here.
  const DEMO_TRAVELLER = {
    firstName: 'Test',
    lastName: 'Traveller',
    gender: 'Prefer not to say',
    dob: '1990-01-01',
    email: 'test.traveller@example.com',
    phone: '9000000000'
  };

  const page = () => (document.body && document.body.dataset.page) || '';

  function listFlights() {
    return Array.from(document.querySelectorAll('.flight-card')).map((card) => {
      const btn = card.querySelector('button[data-flight]');
      const flightNo = card.dataset.flightNumber || (btn && btn.dataset.flight) || '';
      const departTime = card.dataset.departureTime || ((card.querySelector('.times b') || {}).textContent || '').trim();
      const priceEl = card.querySelector('.price .fare');
      const advertised = priceEl ? U.amounts(priceEl.textContent)[0] : null;
      return { id: flightNo, label: `${flightNo} · ${departTime}`, flightNo, departTime, advertised, el: card, priceEl };
    }).filter((f) => f.flightNo && f.advertised);
  }

  // Review page: the site's own price summary rows.
  function reviewLines(ctx) {
    const rows = Array.from(document.querySelectorAll('.summary-main .row:not(.total)'));
    const lines = [];
    for (const row of rows) {
      const labelEl = row.querySelector('[data-label]') || row.querySelector('.label');
      const amtEl = row.querySelector('.amt');
      if (!labelEl || !amtEl) continue;
      const text = amtEl.textContent.trim();
      const amount = (/^[−-]/.test(text) ? -1 : 1) * (U.amounts(text)[0] || 0);
      if (!amount) continue; // "Free"
      const id = row.dataset.row || '';
      const preselected = (id === 'seat' && !!ctx.memo.seatPreselected) || (ctx.memo.preselectedAddons || []).includes(id);
      lines.push({ label: labelEl.textContent.replace(/\s+/g, ' ').trim(), amount, preselected });
    }
    const totalEl = document.querySelector('[data-total]');
    return { total: totalEl ? U.amounts(totalEl.textContent)[0] : null, lines };
  }

  async function run(ctx) {
    const f = ctx.flight;
    switch (page()) {
      case 'search': {
        await ctx.step('Search');
        const btn = await ctx.waitFor(() => Array.from(document.querySelectorAll('button[data-flight]')).find((b) => b.dataset.flight === f.flightNo));
        if (!btn) return ctx.stop('failed', `${f.flightNo} is no longer on the results page.`);
        return ctx.click(btn);
      }
      case 'seat': {
        await ctx.step('Seat');
        const next = await ctx.waitFor('[data-next]');
        const picked = document.querySelector('input[name="seat"]:checked');
        const label = picked && picked.getAttribute('aria-label');
        ctx.memo.seatPreselected = !!(label && U.amounts(label)[0] > 0);
        await ctx.step('Seat');
        return ctx.click(next);
      }
      case 'addons': {
        await ctx.step('Add-ons');
        const next = await ctx.waitFor('[data-next]');
        ctx.memo.preselectedAddons = Array.from(document.querySelectorAll('.addon input[type="checkbox"]:checked')).map((i) => i.name);
        await ctx.step('Add-ons');
        return ctx.click(next); // the site's main button keeps whatever it pre-ticked
      }
      case 'passenger': {
        await ctx.step('Passenger');
        const form = await ctx.waitFor('[data-passenger]');
        if (!form) return ctx.stop('failed', 'Passenger form not found.');
        const t = DEMO_TRAVELLER;
        const fields = [['#first-name', t.firstName], ['#last-name', t.lastName], ['#gender', t.gender],
          ['#date-of-birth', t.dob], ['#email', t.email], ['#phone', t.phone]];
        for (const [sel, value] of fields) {
          const el = form.querySelector(sel);
          if (el) await ctx.fill(el, value);
        }
        const submit = form.querySelector('button[type="submit"]');
        return ctx.click(submit);
      }
      case 'review': {
        await ctx.step('Payment');
        const total = await ctx.waitFor('[data-total]');
        if (!total) return ctx.stop('failed', 'Payment page has no total.');
        const read = reviewLines(ctx);
        if (!read.total) return ctx.stop('failed', 'Could not read the total on the payment page.');
        return ctx.stop('ok', '', read);
      }
      default:
        return ctx.stop('failed', `Unexpected FlyCheapo page "${page() || location.pathname}".`);
    }
  }

  const adapter = {
    name: 'FlyCheapo',
    usesProfile: false, // fills fictional details, never the saved profile
    matches: (url) => /\/demo-site\//.test(new URL(url).pathname),
    listFlights,
    run
  };
  ['localhost', 'localhost:8080', '127.0.0.1', '127.0.0.1:8080', 'hack-abhinav.github.io'].forEach((host) => {
    LA.adapters[host] = adapter;
  });
})();
