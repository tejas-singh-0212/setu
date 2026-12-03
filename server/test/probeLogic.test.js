// Run with: node --test server/test
// Pure probe rules: scheduling intervals, retry policy and health-score maths.

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  normalizeIntervalSec,
  clampRetries,
  backoffMs,
  isTransientFailure,
  healthDelta,
  MIN_INTERVAL_SEC,
  MAX_INTERVAL_SEC,
} = require('../src/services/probeLogic')

test('sub-minute intervals are honoured, not rounded up to a minute', () => {
  assert.equal(normalizeIntervalSec(30), 30)
  assert.equal(normalizeIntervalSec(15), 15)
  assert.equal(normalizeIntervalSec(60), 60)
  assert.equal(normalizeIntervalSec(300), 300)
})

test('intervals are clamped and nonsense falls back to the default', () => {
  assert.equal(normalizeIntervalSec(1), MIN_INTERVAL_SEC)
  assert.equal(normalizeIntervalSec(100000), MAX_INTERVAL_SEC)
  assert.equal(normalizeIntervalSec(45.6), 46)
  for (const bad of [0, -5, NaN, null, undefined, '', 'abc', {}]) {
    assert.equal(normalizeIntervalSec(bad), 60, `expected the default for ${String(bad)}`)
  }
})

test('retries are clamped to 0..5', () => {
  assert.equal(clampRetries(0), 0)
  assert.equal(clampRetries(3), 3)
  assert.equal(clampRetries('2'), 2)
  assert.equal(clampRetries(2.7), 2)
  assert.equal(clampRetries(9), 5)
  assert.equal(clampRetries(-1), 0)
  assert.equal(clampRetries(undefined), 0)
})

test('backoff grows exponentially and is capped', () => {
  assert.equal(backoffMs(1), 300)
  assert.equal(backoffMs(2), 600)
  assert.equal(backoffMs(3), 1200)
  assert.equal(backoffMs(4), 2400)
  assert.equal(backoffMs(5), 3000)
  assert.equal(backoffMs(50), 3000)
  assert.equal(backoffMs(0), 300) // first retry, not "no wait"
})

test('only failures that can clear on their own are retried', () => {
  assert.equal(isTransientFailure({ statusCode: 0 }), true) // no response / timeout
  assert.equal(isTransientFailure({ statusCode: 500 }), true)
  assert.equal(isTransientFailure({ statusCode: 503 }), true)
  assert.equal(isTransientFailure({ statusCode: 404 }), false)
  assert.equal(isTransientFailure({ statusCode: 429 }), false) // retrying only adds load
  assert.equal(isTransientFailure({ statusCode: 200 }), false)
})

test('a clean probe earns health back', () => {
  assert.equal(healthDelta({ ok: true, statusCode: 200, latencyMs: 200 }), 1)
  assert.equal(healthDelta({ ok: true, statusCode: 204, latencyMs: 1000 }), 1) // 1000 is not "slow"
})

test('penalties are unchanged and never earn recovery in the same probe', () => {
  assert.equal(healthDelta({ ok: true, statusCode: 200, latencyMs: 1001 }), -3)
  assert.equal(healthDelta({ ok: false, statusCode: 0, latencyMs: 100 }), -5)
  assert.equal(healthDelta({ ok: false, statusCode: 404, latencyMs: 100 }), -5)
  assert.equal(healthDelta({ ok: false, statusCode: 500, latencyMs: 100 }), -15)
  assert.equal(healthDelta({ ok: false, statusCode: 503, latencyMs: 1500 }), -18)
})
