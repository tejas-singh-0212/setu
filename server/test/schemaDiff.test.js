// Run with: node --test server/test
// Schema inference + diff classification — the rules behind drift detection.

const test = require('node:test')
const assert = require('node:assert/strict')
const {
  inferSchema,
  normalizeExpected,
  diffSchemas,
  summarize,
  nameSimilarity,
} = require('../src/services/schemaDiff')

test('inferSchema reads top-level field types', () => {
  assert.deepEqual(inferSchema({ name: 'India', population: 1.4e9, flag: true, currencies: {} }), {
    fields: { name: 'string', population: 'number', flag: 'boolean', currencies: 'object' },
  })
})

test('inferSchema uses the first element of a REST-style collection', () => {
  assert.deepEqual(inferSchema([{ id: 1 }, { id: 2 }]), { fields: { id: 'number' } })
})

test('inferSchema yields null for payloads with no object to describe', () => {
  for (const payload of [[], null, undefined, 'text', 42, [1, 2, 3]]) {
    assert.equal(inferSchema(payload), null)
  }
})

test('normalizeExpected accepts both stored shapes', () => {
  assert.deepEqual(normalizeExpected({ fields: ['a', 'b'] }), { fields: { a: 'any', b: 'any' } })
  assert.deepEqual(normalizeExpected({ fields: { a: 'string' } }), { fields: { a: 'string' } })
  assert.equal(normalizeExpected(null), null)
})

test('capital → capital_city is classified as a rename', () => {
  const expected = { fields: { name: 'string', capital: 'string', flag: 'string' } }
  const detected = { fields: { name: 'string', capital_city: 'string' } }
  const changes = diffSchemas(expected, detected)
  assert.deepEqual(changes, [
    { changeType: 'renamed', field: 'capital', to: 'capital_city', fromType: 'string', toType: 'string' },
    { changeType: 'removed', field: 'flag', fromType: 'string' },
  ])
})

test('a removed field with no similar addition is a removal, not a rename', () => {
  const changes = diffSchemas({ fields: { flag: 'string' } }, { fields: {} })
  assert.deepEqual(changes, [{ changeType: 'removed', field: 'flag', fromType: 'string' }])
})

test('a type change is reported, an unchanged type is not', () => {
  const changes = diffSchemas(
    { fields: { population: 'number', area: 'number' } },
    { fields: { population: 'string', area: 'number' } }
  )
  assert.deepEqual(changes, [
    { changeType: 'type_changed', field: 'population', fromType: 'number', toType: 'string' },
  ])
})

test('a rename is not proposed across incompatible types', () => {
  // 'total' and 'totals' are similar names, but string → object is not a rename.
  const changes = diffSchemas({ fields: { total: 'string' } }, { fields: { totals: 'object' } })
  assert.deepEqual(changes, [
    { changeType: 'removed', field: 'total', fromType: 'string' },
    { changeType: 'added', field: 'totals', toType: 'object' },
  ])
})

test('additive-only changes are returned as added (the hook ignores them)', () => {
  const changes = diffSchemas({ fields: { a: 'string' } }, { fields: { a: 'string', b: 'number' } })
  assert.deepEqual(changes, [{ changeType: 'added', field: 'b', toType: 'number' }])
})

test('summarize produces the probable-cause line', () => {
  const line = summarize(diffSchemas(
    { fields: { capital: 'string', flag: 'string', population: 'number' } },
    { fields: { capital_city: 'string', population: 'string' } }
  ))
  assert.equal(
    line,
    'Upstream contract change: renamed `capital` → `capital_city`, removed `flag`, `population` changed number→string'
  )
  assert.equal(summarize([]), 'No contract changes detected')
})

test('nameSimilarity is 1 for identical names and 0 for nothing in common', () => {
  assert.equal(nameSimilarity('capital', 'capital'), 1)
  assert.equal(nameSimilarity('', ''), 0)
  assert.ok(nameSimilarity('capital', 'capital_city') >= 0.5)
})
