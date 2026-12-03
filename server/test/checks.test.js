// Run with: node --test server/test
// Dependency-check helpers that can be decided without a network call.

const test = require('node:test')
const assert = require('node:assert/strict')
const { daysUntil } = require('../src/services/checks/ssl')
const { checkDns } = require('../src/services/checks/dns')

const DAY = 24 * 60 * 60 * 1000

test('days left is rounded up, so a certificate with hours to go is not "0 days"', () => {
  const now = Date.now()
  assert.equal(daysUntil(new Date(now + 12 * 60 * 60 * 1000)), 1)
  assert.equal(daysUntil(new Date(now + DAY + 1000)), 2)
  assert.equal(daysUntil(new Date(now + 5 * DAY)), 5)
  // The prober and the dependency check share this function, so they can never
  // disagree about whether "14 days" is still a warning.
  assert.equal(daysUntil(new Date(now + 14 * DAY)), 14)
  assert.equal(daysUntil(new Date(now + 14 * DAY - 1000)), 14)
  assert.equal(daysUntil(new Date(now + 14 * DAY + 1000)), 15)
})

test('an expired certificate is not positive', () => {
  assert.ok(daysUntil(new Date(Date.now() - 2 * DAY)) <= 0)
})

test('a literal IP resolves without a lookup (IPv4 and IPv6)', async () => {
  const v4 = await checkDns('203.0.113.9')
  assert.equal(v4.dnsOk, true)
  assert.deepEqual(v4.upstreamHosts.addresses, ['203.0.113.9'])

  const v6 = await checkDns('2001:db8::1')
  assert.equal(v6.dnsOk, true)
  assert.deepEqual(v6.upstreamHosts.addresses, ['2001:db8::1'])
})
