// Run with: node --test server/test
const test = require('node:test')
const assert = require('node:assert/strict')
const { normalizeOrigin } = require('../src/lib/urls')

test('a trailing slash never leaks into a URL built from an origin', () => {
  // This is what the OAuth callback URL is made of.
  const build = (value) => `${normalizeOrigin(value, 'http://localhost:4000')}/api/auth/google/callback`
  assert.equal(build('https://setu-ananta.vercel.app'), 'https://setu-ananta.vercel.app/api/auth/google/callback')
  assert.equal(build('https://setu-ananta.vercel.app/'), 'https://setu-ananta.vercel.app/api/auth/google/callback')
  assert.equal(build('https://setu-ananta.vercel.app///'), 'https://setu-ananta.vercel.app/api/auth/google/callback')
})

test('the result is comparable with a request Origin header', () => {
  assert.equal(normalizeOrigin('http://localhost:5173/', ''), 'http://localhost:5173')
  assert.equal(normalizeOrigin('  https://setu-ananta.vercel.app  ', ''), 'https://setu-ananta.vercel.app')
})

test('an unset or blank value falls back', () => {
  assert.equal(normalizeOrigin(undefined, 'http://localhost:4000'), 'http://localhost:4000')
  assert.equal(normalizeOrigin('', 'http://localhost:4000'), 'http://localhost:4000')
  assert.equal(normalizeOrigin('   ', 'http://localhost:4000'), 'http://localhost:4000')
  assert.equal(normalizeOrigin('/', 'http://localhost:4000'), 'http://localhost:4000')
})
