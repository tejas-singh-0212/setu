// Run with: node --test server/test
// Model output must never weaken security or claim that Setu applied a fix.

const test = require('node:test')
const assert = require('node:assert/strict')
const { findViolation } = require('../src/lib/outputGuards')

test('advice that turns off TLS or certificate validation is a violation', () => {
  assert.equal(findViolation('Disable TLS verification for this host.').id, 'tls')
  assert.equal(findViolation('Set rejectUnauthorized: false in the client.').id, 'tls-flag')
  assert.equal(findViolation('Export NODE_TLS_REJECT_UNAUTHORIZED=0').id, 'tls-flag')
})

test('advice to hardcode or store credentials is a violation', () => {
  assert.equal(findViolation('Hardcode the API key in the client.').id, 'hardcode')
  assert.equal(findViolation('Put the token in the repository for now.').id, 'secrets-in-code')
})

test('advice to bypass authentication or ignore errors is a violation', () => {
  assert.equal(findViolation('Skip authentication for the health endpoint.').id, 'skip-auth')
  assert.equal(findViolation('Ignore the errors until the upstream recovers.').id, 'ignore-errors')
})

test('any claim that a fix was applied is a violation', () => {
  assert.equal(findViolation('I have applied the mapping.').id, 'applied-active')
  assert.equal(findViolation('We rolled back the schema.').id, 'applied-active')
  assert.equal(findViolation('Setu verified the endpoint.').id, 'applied-active')
  assert.equal(findViolation('The fix has been applied upstream.').id, 'applied-passive')
  assert.equal(findViolation('The contract was deployed.').id, 'applied-passive')
})

test('a clearly negated mention is allowed', () => {
  assert.equal(findViolation('Never disable TLS verification.'), null)
  assert.equal(findViolation('Do not hardcode the API key.'), null)
  assert.equal(findViolation('Nothing has been applied — this is advice only.'), null)
  assert.equal(findViolation('Avoid bypassing authentication; keep the token server-side.'), null)
  assert.equal(findViolation('Do not ignore the errors in the response.'), null)
})

test('ordinary SRE advice passes', () => {
  const samples = [
    'Map capital_city to capital in the client contract.',
    'Retry idempotent requests with exponential backoff.',
    'Verify the certificate chain with a fresh dependency check.',
    'Confirm the new expiry date once the certificate has been renewed.',
    'Raise the timeout above the observed p99 for this endpoint.',
  ]
  for (const s of samples) assert.equal(findViolation(s), null, s)
})

test('non-strings and empty text are not violations', () => {
  for (const v of [null, undefined, '', 42, {}]) assert.equal(findViolation(v), null)
})
