/*
 * "Fix it": undo the tricks the user approved, then verify against the site's own total.
 *
 * Safety rules:
 *  - Acts only on findings the user left switched on.
 *  - Uses the page's own controls (untick the box, pick the free seat, click "Remove"). It never
 *    rewrites prices on the page.
 *  - Never touches a payment form, never presses Pay, never types anything.
 *  - Every fix can be undone with one tap.
 *  - "Saved ₹X" is only claimed when the site's own total really dropped by X.
 */
(function () {
  'use strict';

  const DPB = window.DPB;
  const U = DPB.util;
  const F = (DPB.fixer = {});

  const PAY_RE = /\b(pay|place order|book now|confirm (?:booking|order|payment)|complete (?:booking|purchase))\b/i;
  let lastBatch = null; // { undos: [fn], result }

  function safe(el) {
    if (!el || !el.isConnected) return false;
    if (U.inPaymentArea(el) || U.isSensitive(el)) return false;
    const isButtonish = el.tagName === 'BUTTON' || el.tagName === 'A' || el.type === 'submit';
    if (isButtonish && PAY_RE.test((el.innerText || el.value || '').trim())) return false;
    return true;
  }

  function setSelect(el, value) {
    el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Apply one fix. Returns a function that undoes it, or null if nothing was done.
  function applyOne(f) {
    const fx = f.fix;
    const s = DPB.state.session;
    if (!fx) return null;
    // Labels, clear buttons and plain-language rewrites are drawn by the overlay, not written into the page.
    if (fx.kind === 'chip' || fx.kind === 'proxy') {
      s.fixed[f.id] = true;
      return () => { delete s.fixed[f.id]; };
    }
    const target = fx.el;
    if (!safe(target)) return null;
    let undo = null;
    if (fx.kind === 'click') {
      target.click();
      undo = () => { if (target.isConnected) target.click(); };
    } else if (fx.kind === 'radio') {
      target.click();
      undo = () => { if (fx.prev && fx.prev.isConnected) fx.prev.click(); };
    } else if (fx.kind === 'select') {
      setSelect(target, fx.value);
      undo = () => { if (target.isConnected) setSelect(target, fx.prev); };
    } else if (fx.kind === 'setCheckbox') {
      const changed = target.checked !== fx.checked;
      if (changed) target.click();
      undo = () => { if (changed && target.isConnected) target.click(); };
    }
    if (!undo) return null;
    s.fixed[f.id] = true;
    if (fx.itemKey && s.items[fx.itemKey]) s.items[fx.itemKey].removed = true;
    return () => {
      undo();
      delete s.fixed[f.id];
      if (fx.itemKey && s.items[fx.itemKey]) s.items[fx.itemKey].removed = false;
    };
  }

  // Wait until the site's total changes and settles (or give up after a couple of seconds).
  async function settledTotal(before) {
    let last = before;
    let stable = 0;
    for (let i = 0; i < 20; i++) {
      await U.sleep(150);
      const now = DPB.snapshot().total;
      if (now !== last) {
        last = now;
        stable = 0;
      } else if (now !== before) {
        stable++;
        if (stable >= 2) break;
      }
    }
    return last;
  }

  F.apply = async function (findings) {
    const before = DPB.snapshot().total;
    const undos = [];
    let expected = 0;
    for (const f of findings) {
      const undo = applyOne(f);
      if (!undo) continue;
      undos.push(undo);
      expected += f.saving || 0;
      await U.sleep(120);
    }
    let after = before;
    if (expected > 0 && before != null) after = await settledTotal(before);
    const saved = before != null && after != null ? before - after : 0;
    const ok = expected === 0 || Math.abs(saved - expected) < 1;
    const result = { before, after, expected, saved, ok, count: undos.length, at: Date.now() };
    if (expected > 0 && ok) DPB.state.session.saved = (DPB.state.session.saved || 0) + saved;
    lastBatch = { undos, result };
    DPB.state.lastFix = result;
    DPB.ledger.save();
    return result;
  };

  // ---------------------------------------------------------------------------
  // One price line: where it is on the page, and how to take it off ("Remove" in the panel's list)
  // ---------------------------------------------------------------------------

  const REMOVE_RE = /^(remove|delete|drop|undo|cancel|[×✕x✖]|remove (it|this|insurance|item)|don'?t (add|want)\b.*|no,? (thanks|thank you|i don'?t)\b.*|skip(?: for now)?|not now)$/i;
  const ADDED_RE = /^(added|selected|✓|✔)\b/i; // a toggle that now shows it's on (clicking it again turns it off)

  function controlText(el) {
    return ((el.innerText || el.value || el.getAttribute('aria-label') || '').trim()).replace(/\s+/g, ' ');
  }

  function buttonsIn(box) {
    return Array.from(box.querySelectorAll('button, [role="button"], a[href], input[type="button"]'))
      .filter((b) => !U.isOurs(b) && U.visible(b) && safe(b));
  }

  // { show: element to scroll to, remove: { kind, el, label, prev? } | null, where: "Add Now · Secure Your Trip" }
  F.lineActions = function (line) {
    const s = DPB.state.session;
    const snap = DPB.state.snapshot || {};
    const item = line.item || (s.items || {})[line.key] || {};
    const source = DPB.ledger.sources.get(line.key);
    const inSummary = (el) => snap.summary && snap.summary.el && snap.summary.el.contains(el);
    let remove = null;
    let show = null;

    // 1. Its own checkbox or radio button (ticked, same price, same words).
    const linked = line.linked || (snap.choices || []).find((c) =>
      (c.kind === 'checkbox' || c.kind === 'radio') && c.checked && c.price === line.amount && U.shareToken(line.label, c.text));
    if (linked) {
      show = linked.anchor || linked.el;
      if (linked.kind === 'checkbox') remove = { kind: 'click', el: linked.el, label: 'Untick it' };
      else {
        const free = (snap.choices || []).find((c) => c.kind === 'radio' && c.name === linked.name && !c.disabled &&
          (c.price === 0 || /\b(no|none|don'?t|skip|without|not)\b/i.test(c.text)));
        if (free) remove = { kind: 'radio', el: free.el, prev: linked.el, label: `Pick "${U.short(U.stripMoney(free.text), 24)}"` };
      }
    }
    // 2. Controls on its own row in the price summary (a "Remove" or "×", a ticked box).
    if (!remove) {
      const ctl = (line.controls || []).find((c) => c.tagName !== 'SELECT' && REMOVE_RE.test(controlText(c))) ||
        (line.controls || []).find((c) => c.type === 'checkbox' && c.checked);
      if (ctl && safe(ctl)) remove = { kind: 'click', el: ctl, label: controlText(ctl) || 'Untick it' };
    }
    // 3. Where it was added: a "Remove" near the button the user clicked, or that button now saying "Added".
    const card = source && source.isConnected ? DPB.ledger.cardOf(source, line.label) : null;
    if (card) show = show || card;
    if (!remove && card) {
      const btn = buttonsIn(card).find((b) => REMOVE_RE.test(controlText(b))) ||
        (ADDED_RE.test(controlText(source)) || source.getAttribute('aria-pressed') === 'true' ? source : null);
      if (btn) remove = { kind: 'click', el: btn, label: controlText(btn) || 'Remove' };
    }
    // 4. Anywhere else on the page: a section about it ("Travel Insurance") with a Remove / No thanks.
    if (!remove || !show) {
      const boxes = Array.from(document.querySelectorAll('section, article, li, [class*="card" i], [class*="addon" i], [class*="insur" i], div'))
        .filter((b) => !U.isOurs(b) && !inSummary(b) && U.visible(b) && U.text(b).length < 600 && U.shareToken(line.label, U.text(b)));
      // The smallest box that mentions it and has a button: the add-on's own card.
      boxes.sort((a, b) => U.text(a).length - U.text(b).length);
      for (const box of boxes) {
        const btn = buttonsIn(box).find((b) => REMOVE_RE.test(controlText(b)));
        if (!show && buttonsIn(box).length) show = box;
        if (!remove && btn) {
          remove = { kind: 'click', el: btn, label: controlText(btn) };
          show = show || box;
        }
        if (remove && show) break;
      }
    }
    return {
      show: show || line.el,
      remove,
      where: item.via ? [item.via.text, item.via.section].filter(Boolean).join(' · ') : ''
    };
  };

  // Take one line off with the page's own control, then check the site's own total really dropped.
  F.removeLine = async function (line) {
    const a = F.lineActions(line);
    if (!a.remove || !safe(a.remove.el)) return { ok: false, reason: 'no-control' };
    const before = DPB.snapshot().total;
    a.remove.el.click();
    const after = before != null ? await settledTotal(before) : null;
    const dropped = before != null && after != null ? before - after : 0;
    const s = DPB.state.session;
    const item = (s.items || {})[line.key];
    if (dropped > 0 && item) item.removed = true;
    // Undo puts it back with the opposite control (the ticked box again, or the radio picked before).
    const undoEl = a.remove.kind === 'radio' ? a.remove.prev : a.remove.kind === 'click' && a.remove.el.type === 'checkbox' ? a.remove.el : null;
    lastBatch = undoEl ? { undos: [() => { if (undoEl.isConnected) undoEl.click(); }], result: { expected: 0 } } : null;
    DPB.ledger.save();
    return { ok: dropped > 0, before, after, dropped, expected: line.amount, label: line.label };
  };

  F.canUndo = () => !!(lastBatch && lastBatch.undos.length);

  F.undo = async function () {
    if (!lastBatch) return;
    const { undos, result } = lastBatch;
    for (const undo of undos.slice().reverse()) {
      undo();
      await U.sleep(120);
    }
    if (result.expected > 0 && result.ok) DPB.state.session.saved = Math.max(0, (DPB.state.session.saved || 0) - result.saved);
    lastBatch = null;
    DPB.state.lastFix = null;
    DPB.ledger.save();
  };
})();
