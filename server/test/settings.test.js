// Run with: node --test server/test
// Settings validation, and the guarantee that the recovery-era keys are gone.

const test = require('node:test')
const assert = require('node:assert/strict')

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://unused'

const settings = require('../src/services/settings')

test('defaults no longer carry recovery-era or RAG keys', () => {
  for (const key of ['requireApproval', 'dryRunDefault', 'maxRecoveryPerHour', 'ragEnabled']) {
    assert.ok(!(key in settings.DEFAULTS), `${key} should not be a default`)
    assert.ok(!(key in settings.WRITABLE), `${key} should not be writable`)
    assert.ok(!settings.LOCKED.includes(key), `${key} should not be locked`)
  }
  assert.deepEqual(settings.LOCKED, [])
})

test('inherited Object.prototype keys are not writable settings', () => {
  // `in` would have accepted these: PUT /api/settings {"toString": 1} answered 200.
  for (const key of ['toString', 'constructor', 'hasOwnProperty', '__proto__']) {
    assert.match(settings.validate({ [key]: 1 }).errors[0], /not a writable setting/, key)
  }
})

test('valid values pass', () => {
  assert.deepEqual(
    settings.validate({
      latencyThresholdMs: 1500,
      consecutiveSlow: 4,
      probeIntervalDefault: 30,
    }),
    { errors: [] }
  )
})

test('unknown and out-of-range keys are rejected with a reason', () => {
  assert.match(settings.validate({ requireApproval: false }).errors[0], /not a writable setting/)
  assert.match(settings.validate({ latencyThresholdMs: 50 }).errors[0], /Invalid value/)
  assert.match(settings.validate({ consecutiveSlow: 0 }).errors[0], /Invalid value/)
  assert.match(settings.validate({ probeIntervalDefault: 45 }).errors[0], /Invalid value/)
  assert.match(settings.validate({ ragEnabled: true }).errors[0], /not a writable setting/)
  assert.match(settings.validate({}).errors[0], /No settings provided/)
  assert.match(settings.validate([]).errors[0], /JSON object/)
  assert.match(settings.validate(null).errors[0], /JSON object/)
})
