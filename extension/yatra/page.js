// Match the labels visible in the domestic, one-adult walkthrough.
'use strict';

const YatraPage = (() => {
  const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const visible = (el) => !!el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const value = (el) => clean(el?.matches('input[type=button],input[type=submit]') ? el.value : el?.innerText);
  function reachable(el) {
    if (!visible(el)) return false;
    el.scrollIntoView({ block: 'center', behavior: 'instant' });
    const rect = el.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return !!top && el.contains(top);
  }
  const currency = /(?:₹|INR\b|Rs\.?)\s*([\d,]+(?:\.\d{1,2})?)/gi;
  const amounts = (s) => Array.from(s.matchAll(currency), (m) => Number(m[1].replace(/,/g, '')));
  const money = (n) => (n < 0 ? '−₹' : '₹') + Math.abs(n).toLocaleString('en-IN', { maximumFractionDigits: 2 });
  const text = (pattern, root = document.body) => {
    if (!root) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const p = walker.currentNode.parentElement;
      if (pattern.test(clean(walker.currentNode.data)) && visible(p) &&
          !p.closest('script,style,textarea,select,[data-dpb-ui]')) return p;
    }
    return null;
  };

  function around(el, test) {
    for (let p = el; p && p !== document.body; p = p.parentElement) {
      if (test(p)) return p;
    }
    return null;
  }

  function control(label, root = document.body) {
    const candidates = Array.from(root?.querySelectorAll('button,a,input[type=submit],input[type=button],[role=button]') || [])
      .filter((el) => visible(el) && !el.disabled && el.getAttribute('aria-disabled') !== 'true' &&
        label.test(value(el)));
    if (candidates.length === 1) return candidates[0];
    // Some checkout links are styled spans or divs.
    if (candidates.length) return null;
    const el = text(label, root);
    return el && label.test(value(el)) && !el.closest('[disabled],[aria-disabled=true]') ? el : null;
  }

  // The nearest section enclosing both its heading and target avoids collapsed
  // accordions, repeated Continue buttons and amounts in the promo-code sidebar.
  const section = (heading, contains) => around(text(heading), contains);

  function identity(s) {
    const flight = /\b([A-Z][A-Z0-9]|[0-9][A-Z])\s*[-–]\s*(\d{2,4})\b/.exec(s) ||
      /\b([A-Z][A-Z0-9]|[0-9][A-Z])\s+(\d{2,4})\b/.exec(s);
    const time = /\b(?:[01]\d|2[0-3]):[0-5]\d\b/.exec(s);
    return flight && time ? { flight: (flight[1] + flight[2]).toUpperCase(), departure: time[0] } : null;
  }

  const isCheckout = () => location.hostname === 'secure.yatra.com' &&
    /^\/checkout-ui\/dom2\/price\/?$/.test(location.pathname);
  const flightKey = () => new URLSearchParams(location.search).get('flightIdCSV') || '';
  function selected() {
    if (isCheckout()) {
      const trip = section(/^Your Trip Details$/i, (el) => identity(value(el)));
      return trip && { ...identity(value(trip)), atCheckout: true };
    }
    const fare = section(/^Fare Options$/i, (el) => control(/^Book Now$/i, el) && identity(value(el)));
    return fare && { ...identity(value(fare)), button: control(/^Book Now$/i, fare), atCheckout: false };
  }

  function inGateway() {
    return !!(text(/^Payment Method$/i) || text(/^Payment Details$/i) || text(/^Scan QR & Pay$/i));
  }

  function gatewayFlight() {
    const box = section(/^Booking Summary$/i, (el) => identity(value(el)));
    return box && identity(value(box));
  }

  function priceRow(root, pattern) {
    const label = text(pattern, root);
    if (!label) return null;
    for (let p = label; p && root.contains(p); p = p.parentElement) {
      const found = amounts(value(p));
      if (found.length) return found.length === 1 ? found[0] : null;
    }
    return null;
  }

  function fareSummary() {
    const box = section(/^Fare Summary$/i, (el) => text(/^Total Amount\b/i, el));
    if (!box) return null;
    const read = (pat) => priceRow(box, pat);
    const summary = {
      base: read(/^Base Fare\b/i), fees: read(/^Fee\s*&\s*Surcharges\b/i),
      addons: read(/^Add[\s-]?Ons\b/i), seats: read(/^Seats?(?:\s*[×x])?$/i),
      meals: read(/^Meals?(?:\s*[×x])?$/i), baggage: read(/^Baggage(?:\s*[×x])?$/i),
      discount: read(/^Discounts?\b/i), total: read(/^Total Amount\b/i)
    };
    if (summary.addons == null && summary.base != null && summary.fees != null &&
        summary.seats == null && summary.meals == null && summary.baggage == null &&
        summary.total === summary.base + summary.fees - (summary.discount || 0)) summary.addons = 0;
    return summary;
  }

  function gatewayQuote() {
    const box = section(/^Payment Details$/i, (el) => text(/^You Pay\b/i, el));
    if (!box) return null;
    const total = priceRow(box, /^You Pay\b/i);
    if (total === null) return null;
    return {
      total, flightPrice: priceRow(box, /^Total Flight Price\b/i),
      discount: priceRow(box, /^(?:\(-\)\s*)?Promo\s*code(?:\s+Discount)?\b/i),
      fee: priceRow(box, /^Convenience Fee\b/i)
    };
  }

  function field(labelPattern, types) {
    const label = text(labelPattern);
    if (!label) return null;
    const linked = label.closest('label')?.control;
    if (linked?.matches(types) && visible(linked)) return linked;
    const group = around(label, (el) => el.querySelector(types));
    const inputs = Array.from(group?.querySelectorAll(types) || []).filter(visible);
    return inputs.length === 1 ? inputs[0] : null;
  }

  function fillGuest(profile) {
    const fields = [
      [field(/^First Name\s*&\s*Middle Name\s*\*?$/i, 'input:not([type]),input[type=text]'), profile.first],
      [field(/^Last Name\s*\*?$/i, 'input:not([type]),input[type=text]'), profile.last],
      [field(/^Email Address\s*\*?$/i, 'input:not([type]),input[type=email],input[type=text]'), profile.email],
      [field(/^Phone Number\s*\*?$/i, 'input:not([type]),input[type=tel],input[type=text],input[type=number]'), profile.phone]
    ];
    const gender = text(new RegExp('^' + (profile.gender === 'Female' ? 'Female' : 'Male') + '$', 'i'),
      around(text(/^Gender\s*\*?$/i), (el) => text(/^Male$/i, el) && text(/^Female$/i, el)));
    if (!gender || new Set(fields.map(([input]) => input)).size !== fields.length ||
        fields.some(([input]) => !input || input.disabled || input.readOnly)) return false;
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const [input, str] of fields) {
      set.call(input, str);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
    gender.click();
    return true;
  }

  return { text, value, visible, reachable, around, control, section, selected, isCheckout, flightKey, inGateway,
    gatewayFlight, fareSummary, gatewayQuote, fillGuest, money };
})();
