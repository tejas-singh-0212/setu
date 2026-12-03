// Run with: node --test server/test
// Pure telemetry maths: percentiles, window stats, the latency curve and the
// consecutive-slow streak that drives the alert.

const test = require('node:test')
const assert = require('node:assert/strict')

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://unused'

const { percentile, buildStats, buildCurve, consecutiveSlow } = require('../src/services/telemetry')

const at = (ms) => new Date(ms)

test('percentile uses nearest-rank and returns null for no data', () => {
  assert.equal(percentile([], 50), null)
  assert.equal(percentile([10], 99), 10)
  assert.equal(percentile([10, 20, 30, 40], 50), 20)
  assert.equal(percentile([10, 20, 30, 40], 99), 40)
  assert.equal(percentile([40, 10, 30, 20], 50), 20) // order of input does not matter
})

test('buildStats counts breaches, failures and SLA compliance', () => {
  const probes = [
    { at: at(0), latencyMs: 100, ok: true },
    { at: at(1000), latencyMs: 900, ok: true },
    { at: at(2000), latencyMs: 1500, ok: true },
    { at: at(3000), latencyMs: 0, ok: false },
  ]
  const stats = buildStats(probes, 1000)
  assert.equal(stats.total, 4)
  assert.equal(stats.p50, 100)
  assert.equal(stats.p99, 1500)
  assert.equal(stats.slaBreaches, 1)
  assert.equal(stats.slaCompliance, 75)
  assert.equal(stats.errorRate, 25)
})

test('buildStats on an empty window reports nulls, not zeros', () => {
  const stats = buildStats([], 1000)
  assert.equal(stats.total, 0)
  assert.equal(stats.p50, null)
  assert.equal(stats.slaCompliance, null)
  assert.equal(stats.errorRate, null)
})

test('buildCurve buckets probes and flags only the buckets over the threshold', () => {
  const from = 0
  const to = 4000
  const probes = [
    { at: at(100), latencyMs: 100, ok: true }, // bucket 0
    { at: at(1100), latencyMs: 1900, ok: true }, // bucket 1
    { at: at(9000), latencyMs: 5000, ok: true }, // outside the window
  ]
  const curve = buildCurve(probes, from, to, 1000, 4)
  assert.equal(curve.length, 4)
  assert.deepEqual(curve.map((p) => p.count), [1, 1, 0, 0])
  assert.deepEqual(curve.map((p) => p.breached), [false, true, false, false])
  assert.equal(curve[2].p99, null)
})

test('consecutiveSlow counts the leading run over the threshold, newest first', () => {
  const probes = [
    { latencyMs: 1500 },
    { latencyMs: 1200 },
    { latencyMs: 300 }, // streak stops here
    { latencyMs: 1500 },
  ]
  assert.equal(consecutiveSlow(probes, 1000), 2)
  assert.equal(consecutiveSlow([{ latencyMs: 300 }], 1000), 0)
  assert.equal(consecutiveSlow([], 1000), 0)
})
