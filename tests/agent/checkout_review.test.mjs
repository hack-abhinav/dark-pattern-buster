import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = (name) => readFileSync(new URL(`../../extension/agent/${name}.js`, import.meta.url), 'utf8');

function priceTracker() {
  let now = 2000;
  let rescanCount = 0;
  const DPB = { util: { schedule: (fn) => fn }, platform: { isExtension: false } };
  vm.runInNewContext(source('ledger'), {
    window: { DPB }, location: { host: 'flight.test' }, Date: { now: () => now },
    sessionStorage: { setItem() {} }
  });
  const observe = (total, lines = [['fare', 4999]]) => DPB.ledger.observePrice({
    total, step: 'Payment', summary: { lines: lines.map(([key, amount]) => ({ key, amount })) }
  }, () => rescanCount++);
  const settle = (total, lines) => {
    assert.equal(observe(total, lines), null);
    now += 650;
    return observe(total, lines);
  };
  return { observe, settle, rescanCount: () => rescanCount };
}

test('raises an informational alert for a stable unexplained increase', () => {
  const price = priceTracker();
  assert.equal(price.settle(4999), null);
  const alert = price.settle(5248);
  assert.deepEqual(JSON.parse(JSON.stringify(alert)), { before: 4999, after: 5248, unexplained: 249 });
  assert.equal(price.observe(5248).unexplained, 249);
  assert.ok(price.rescanCount() >= 2);
});

test('explained changes, negative discount rows and transient totals stay quiet', () => {
  const price = priceTracker();
  price.settle(4999);
  assert.equal(price.settle(5248, [['fare', 4999], ['fee', 349], ['discount', -100]]), null);
  assert.equal(price.observe(5448, [['fare', 4999], ['fee', 349], ['discount', -100]]), null);
  assert.equal(price.settle(5448, [['fare', 4999], ['fee', 549], ['discount', -100]]), null);
});

test('wording reviews share in-flight work and have a separate budget', async () => {
  let requests = 0;
  let resolve;
  const session = { aiCache: {} };
  const DPB = {
    util: {}, ledger: { save() {} },
    state: { session, snapshot: { step: 'Payment' } },
    platform: { backend: () => { requests++; return new Promise((done) => { resolve = done; }); } }
  };
  vm.runInNewContext(source('ai'), { window: { DPB } });
  const review = (text) => DPB.ai.review({ text, element_type: 'button' });
  assert.equal((await review('Booking reference AB1239')).error, 'private');
  const first = review('Continue with fewer perks');
  const duplicate = review('Continue with fewer perks');
  assert.equal(requests, 1);
  resolve({ data: { pattern: 'none' } });
  await Promise.all([first, duplicate]);
  await review('Continue with fewer perks');
  assert.equal(requests, 1);
  const second = review('Decline this optional service');
  resolve({ data: { pattern: 'insufficient_evidence', fallback_reason: 'rate_limited' } });
  await second;
  assert.equal((await review('Another checkout control')).error, 'budget');
  assert.equal(requests, 2);
});
