/*
 * AI checks for the subtle cases rules can't settle: guilt-trip wording (confirm shaming) and
 * double-negative checkboxes (trick questions).
 *
 * Only the short text of the suspicious element goes to the backend (our FastAPI server → Claude). Never prices you typed, payment fields or personal details. Rule results show first;
 * AI verdicts arrive in the background. If the backend can't be reached, the finding stays a
 * "possible trick" and is never fixed automatically.
 */
(function () {
  'use strict';

  const DPB = window.DPB;
  const U = DPB.util;
  const P = DPB.platform;
  const A = (DPB.ai = {});

  const pending = new Map();
  const MAX_AUTOMATIC = 6;
  const MAX_REVIEWS = 2;
  const failed = new Map();
  A.engine = null; // 'claude-api' | 'bedrock' | 'local-fallback' | 'offline'

  function cacheKey(need) {
    return JSON.stringify([need.kind, need.text, need.element_type, need.step]);
  }

  function request(need, budget, limit) {
    const session = DPB.state.session;
    const body = { ...need, step: DPB.state.snapshot.step };
    const key = cacheKey(body);
    if (session.aiCache[key]) return Promise.resolve(session.aiCache[key]);
    if (pending.has(key)) return pending.get(key);
    const text = need.text;
    if (text.length > 400 || /[^\s@]+@[^\s@]+\.[^\s@]+|\d(?:[\s().-]*\d){7,}|\b(?:pnr|otp|cvv|passport|aadhaar|booking ref(?:erence)?)\b/i.test(text)) {
      return Promise.resolve({ error: 'private' });
    }
    session[budget] = session[budget] || 0;
    if (session[budget] >= limit) return Promise.resolve({ error: 'budget' });
    session[budget]++;
    DPB.ledger.save();
    const work = P.backend('/analyse', { body, timeout: 9000 }).then((res) => {
      const verdict = res && res.data ? res.data : { error: 'unavailable' };
      if (!verdict.error && !verdict.fallback_reason) session.aiCache[key] = verdict;
      return verdict;
    }).catch(() => ({ error: 'unavailable' })).finally(() => pending.delete(key));
    pending.set(key, work);
    return work;
  }

  // Turn a candidate finding into a real one using the AI verdict, or drop it.
  function apply(f, verdict) {
    if (verdict.error) {
      return Object.assign({}, f, {
        status: 'unchecked',
        confidence: 'medium',
        source: 'rule',
        fix: null,
        explain: f.explain + " The AI wording check is unavailable."
      });
    }
    if (verdict.pattern !== f.pattern || verdict.confidence === 'low') return null;
    const out = Object.assign({}, f, {
      status: 'open',
      confidence: verdict.confidence === 'high' ? 'high' : 'medium',
      source: verdict.engine === 'local-fallback' ? 'ai-fallback' : 'ai',
      explain: verdict.explanation || f.explain
    });
    if (f.pattern === 'trick_question') {
      // checked_means: what ticking the box really does ("opt_in" to offers, or "opt_out").
      const optOutChecked = verdict.checked_means === 'opt_out';
      const el = f.el;
      const optedIn = el.checked ? verdict.checked_means === 'opt_in' : verdict.checked_means === 'opt_out';
      out.title = !verdict.checked_means ? 'Confusing checkbox: review the wording'
        : optedIn ? 'Confusing checkbox: right now it signs you up for offers' : 'Confusing checkbox (set to no offers)';
      out.fix = verdict.confidence === 'high' && ['opt_in', 'opt_out'].includes(verdict.checked_means)
        ? { kind: 'setCheckbox', el, checked: optOutChecked, chip: 'Send me offers: No', label: 'Rewrite it and set it to "No offers"' }
        : null;
    }
    return out;
  }

  A.resolve = function (findings, onUpdate) {
    const s = DPB.state.session;
    return findings.map((f) => {
      if (!f.needsAI) return f;
      const key = cacheKey({ ...f.needsAI, step: DPB.state.snapshot.step });
      const cached = s.aiCache[key] || failed.get(key);
      if (cached) {
        A.engine = cached.error ? 'offline' : cached.engine;
        return apply(f, cached);
      }
      if (!pending.has(key)) {
        request(f.needsAI, 'automaticChecks', MAX_AUTOMATIC).then((verdict) => {
          if (verdict.error || verdict.fallback_reason) failed.set(key, verdict);
          DPB.ledger.save();
          onUpdate();
        });
      }
      return f; // still "checking"
    }).filter(Boolean);
  };

  A.reviewOptions = function (snap) {
    if (!snap.summary || snap.step === 'Done') return [];
    const options = [
      ...snap.choices.filter((c) => c.kind === 'checkbox').map((c) => ({ text: c.text, element_type: 'checkbox' })),
      ...snap.controls.filter((c) => !c.inPayment && !U.isSensitive(c.el))
        .map((c) => ({ text: c.text, element_type: c.el.tagName.toLowerCase() }))
    ];
    const seen = new Set();
    return options.filter(({ text }) => {
      if (!text || text.length < 5 || text.length > 140 || seen.has(text)) return false;
      seen.add(text);
      return true;
    }).slice(0, 24);
  };

  A.review = (choice) => request({ ...choice, kind: 'wording_review' }, 'manualChecks', MAX_REVIEWS);
})();
