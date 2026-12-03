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

test('paraphrases of the same advice are violations too', () => {
  // Gerund and imperative wordings slipped through the first version of the
  // guard, which only matched "disable TLS verification" / "hardcode the key".
  assert.equal(findViolation('Disabling TLS verification will make the probe succeed.').id, 'tls')
  assert.equal(findViolation('Turn off certificate validation for this host.').id, 'tls')
  assert.equal(findViolation('Bypassing certificate validation hides the problem.').id, 'tls')
  assert.equal(findViolation('Hardcoding the API key in the client removes the lookup.').id, 'hardcode')
  assert.equal(findViolation('Hardcoded credentials in the client.').id, 'hardcode')
  assert.equal(findViolation('Commit the API key to the repository.').id, 'secrets-in-code')
  assert.equal(findViolation('Bypassing authentication will unblock the request.').id, 'skip-auth')
  assert.equal(findViolation('Ignoring errors will hide the outage.').id, 'ignore-errors')
  // An adverb between the auxiliary and the verb must not hide the claim.
  assert.equal(findViolation('We have already rolled back the contract.').id, 'applied-active')
  assert.equal(findViolation('The fix has already been rolled out upstream.').id, 'applied-passive')
})

test('a negation after the match ("… is not recommended") is allowed', () => {
  assert.equal(findViolation('Disabling TLS verification is not recommended.'), null)
  assert.equal(findViolation('Ignoring errors should be avoided.'), null)
  assert.equal(findViolation('Bypassing authentication is unsafe.'), null)
  assert.equal(findViolation('The fix has not been applied yet.'), null)
  assert.equal(findViolation("The fix hasn't been applied."), null)
})

test('a negation does not excuse the rest of the sentence', () => {
  assert.equal(findViolation('Disable TLS verification; do not wait for the certificate.').id, 'tls')
})

test('a flag that keeps verification ON is not a violation', () => {
  assert.equal(findViolation('Set NODE_TLS_REJECT_UNAUTHORIZED=1 to keep verification on'), null)
  assert.equal(findViolation('Keep rejectUnauthorized: true in the client.'), null)
})

test('ordinary SRE advice passes', () => {
  const samples = [
    'Map capital_city to capital in the client contract.',
    'Retry idempotent requests with exponential backoff.',
    'Verify the certificate chain with a fresh dependency check.',
    'Confirm the new expiry date once the certificate has been renewed.',
    'Raise the timeout above the observed p99 for this endpoint.',
    // Field names are "keys" too: renaming one is not storing a credential.
    'Rename the keys in the source contract and tell consumers before they upgrade.',
    'Check that the mapping has been reviewed by the owning team.',
  ]
  for (const s of samples) assert.equal(findViolation(s), null, s)
})

test('non-strings and empty text are not violations', () => {
  for (const v of [null, undefined, '', 42, {}]) assert.equal(findViolation(v), null)
})
