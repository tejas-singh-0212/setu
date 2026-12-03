// Run with: node --test server/test
const test = require('node:test')
const assert = require('node:assert/strict')
process.env.TZ = 'Asia/Kolkata' // proves the helpers are host-timezone independent
const { toIso, toEpoch, isoFields } = require('../src/lib/time')

test('Date objects serialise as UTC ISO', () => {
  assert.equal(toIso(new Date('2026-01-02T03:04:05Z')), '2026-01-02T03:04:05.000Z')
})

test('zone-qualified strings are preserved as the same instant', () => {
  assert.equal(toIso('2026-01-02T03:04:05+05:30'), '2026-01-01T21:34:05.000Z')
})

test('bare wall-clock strings are treated as UTC, not host-local', () => {
  // pg hands back this exact shape for naive columns; reading it as IST would shift 5h30m.
  assert.equal(toIso('2026-01-02 03:04:05'), '2026-01-02T03:04:05.000Z')
})

test('microsecond precision is accepted', () => {
  assert.equal(toIso('2026-01-02 03:04:05.123456+00'), '2026-01-02T03:04:05.123Z')
})

test('missing / invalid values become null (never "Invalid Date")', () => {
  for (const v of [null, undefined, '', 'not-a-date']) assert.equal(toIso(v), null)
})

test('toEpoch mirrors toIso', () => {
  assert.equal(toEpoch('2026-01-02T03:04:05Z'), Date.parse('2026-01-02T03:04:05Z'))
  assert.equal(toEpoch(null), null)
})

test('isoFields only rewrites the columns present', () => {
  const row = { created_at: new Date('2026-01-02T03:04:05Z'), name: 'x' }
  const out = isoFields(row, ['created_at', 'missing'])
  assert.deepEqual(out, { created_at: '2026-01-02T03:04:05.000Z', name: 'x' })
})
