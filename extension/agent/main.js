/*
 * The agent loop: Watch → Detect → Explain → Fix → Verify.
 *
 * Watch:   re-read the page whenever it changes (MutationObserver) or the user clicks.
 * Detect:  rules first (rules.js), AI for the subtle cases (ai.js).
 * Explain: the overlay lists each trick, what it costs and its CCPA name (overlay.js).
 * Fix:     only after the user taps "Fix it", only the fixes they left on (fixer.js).
 * Verify:  re-read the site's own total before claiming any saving.
 */
(async function () {
  'use strict';

  const DPB = window.DPB;
  const root = document.documentElement;

  // One agent per page: the extension and the in-page preview never run together.
  if (!DPB || root.hasAttribute('data-dpb')) return;
  root.setAttribute('data-dpb', DPB.platform.isExtension ? 'extension' : 'preview');

  // A tab the look-ahead opened to walk one flight to the payment page: run that, not the agent.
  // Once the tab is handed to the user ("Continue", or the site needs them), the agent starts here too.
  const lookahead = DPB.lookahead; // absent in the demo preview and the popup's read-only check
  let handover = null;
  if (lookahead) {
    const job = await lookahead.job();
    if (job?.group) {
      let active = false;
      const run = async () => {
        if (active) return;
        active = true;
        try {
          const { job: current } = await DPB.platform.send({ type: 'lookahead:job' });
          if (current?.group) await lookahead.runWorker(current);
        } finally {
          active = false;
        }
      };
      chrome.runtime.onMessage.addListener((message, sender, reply) => {
        if (message?.type !== 'group:resume-worker' || sender.id !== chrome.runtime.id || active) return;
        reply({ ok: true });
        run();
      });
      if (!job.group.paused) await run();
      return;
    }
    if (job && !(handover = await lookahead.runWorker(job))) return;
  }

  DPB.state.readOnly = !!window.DPB_READ_ONLY;
  DPB.state.lang = (await DPB.platform.settings()).lang;

  await DPB.ledger.init();
  if (handover) DPB.ledger.seedFromLookahead(handover);
  DPB.ledger.listen();

  const rescan = DPB.util.schedule(scan, 700);

  DPB.overlay.mount({
    onFix: async () => {
      const result = await DPB.fixer.apply(DPB.overlay.selectedFixes());
      await scan();
      return result;
    },
    onUndo: async () => {
      await DPB.fixer.undo();
      await scan();
    }
  });

  async function scan() {
    const snap = DPB.snapshot();
    DPB.state.snapshot = snap;
    DPB.ledger.enterStep(snap.step);
    DPB.ledger.update(snap);
    DPB.state.priceAlert = DPB.ledger.observePrice(snap, rescan);
    const found = DPB.rules.run(snap, DPB.state.session);
    DPB.state.findings = DPB.ai.resolve(found, rescan);
    DPB.ledger.recordFindings(DPB.state.findings);
    // Results page: get the look-ahead ready; it checks a flight only when the user taps its "Real price" button.
    if (lookahead && !snap.summary && !DPB.state.readOnly) lookahead.maybeStart(rescan);
    DPB.state.forecast = snap.summary ? null : (lookahead && lookahead.forecast()) || DPB.ledger.forecast();
    if (snap.step === 'Done') await DPB.ledger.finish();
    DPB.overlay.render();
  }

  new MutationObserver((mutations) => {
    if (mutations.every((m) => DPB.util.isOurs(m.target))) return;
    rescan();
  }).observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['class', 'hidden', 'disabled', 'aria-checked', 'aria-pressed', 'value']
  });
  document.addEventListener('change', rescan, true);
  document.addEventListener('click', () => setTimeout(rescan, 60), true);

  await scan();
  // A second look shortly after load, so countdowns can be seen ticking.
  setTimeout(rescan, 1500);
})();
