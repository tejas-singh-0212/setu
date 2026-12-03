// Run with: node --test server/test
// SSRF guard. Every case here is decided without touching the network:
// isPrivateIp and assertHostAllowed are pure, dns.lookup answers a literal IP
// from its own parser, and safeFetch refuses a blocked host before it connects.

const test = require('node:test')
const assert = require('node:assert/strict')
const { isPrivateIp, guardedLookup, assertHostAllowed, safeFetch } = require('../src/lib/netGuard')

test('non-routable IPv4 ranges are refused', () => {
  const blocked = [
    '127.0.0.1', '127.255.255.254', // loopback
    '10.0.0.1', '10.255.255.255', // private
    '172.16.0.1', '172.31.255.255', // private
    '192.168.1.1', // private
    '169.254.169.254', // link-local / cloud metadata
    '100.64.0.1', // CGNAT
    '0.0.0.0', // "this network"
    '192.0.0.1', '192.0.2.5', '198.51.100.7', '203.0.113.9', // IETF / documentation
    '198.18.0.1', // benchmarking
    '224.0.0.1', '255.255.255.255', // multicast / broadcast
  ]
  for (const ip of blocked) assert.equal(isPrivateIp(ip), true, ip)
})

test('public IPv4 addresses are allowed', () => {
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '192.169.0.1', '100.128.0.1', '93.184.216.34']) {
    assert.equal(isPrivateIp(ip), false, ip)
  }
})

test('IPv6 loopback, unspecified, ULA, link-local, site-local and multicast are refused', () => {
  const blocked = [
    '::1', '::',
    'fc00::1', 'fd12:3456::1', // unique local
    'fe80::1', 'fe90::1', 'febf::1', // link-local fe80::/10
    'fec0::1', // site-local fec0::/10
    'ff02::1', // multicast
    '2001:db8::1', // documentation
    '100::1', // discard-only
  ]
  for (const ip of blocked) assert.equal(isPrivateIp(ip), true, ip)
})

test('public IPv6 addresses are allowed', () => {
  for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888', 'fb00::1', 'fe00::1', '2001:0db9::1']) {
    assert.equal(isPrivateIp(ip), false, ip)
  }
})

// The bypasses the earlier guard missed: an IPv4 address smuggled through an
// IPv6 literal, in dotted and in hex form, and a link-local address outside
// the fe80::/64 subnet.
test('an IPv4 address inside an IPv6 literal is judged as that IPv4 address', () => {
  const blocked = [
    '::ffff:127.0.0.1', // IPv4-mapped, dotted
    '::ffff:7f00:1', // IPv4-mapped, hex (what URL parsing produces)
    '0:0:0:0:0:ffff:127.0.0.1', // IPv4-mapped, fully expanded
    '::ffff:a9fe:a9fe', // 169.254.169.254
    '::ffff:169.254.169.254',
    '::ffff:10.0.0.1',
    '::ffff:192.168.1.1',
    '::ffff:c0a8:101',
    '::127.0.0.1', // IPv4-compatible (deprecated)
    '::7f00:1',
    '64:ff9b::7f00:1', // NAT64 well-known prefix
    '2002:7f00:1::1', // 6to4
    '2002:0a00:0001::',
  ]
  for (const ip of blocked) assert.equal(isPrivateIp(ip), true, ip)

  const allowed = ['::ffff:8.8.8.8', '::ffff:808:808', '64:ff9b::808:808', '2002:0808:0808::']
  for (const ip of allowed) assert.equal(isPrivateIp(ip), false, ip)
})

test('a string that is not an IP address at all is not judged as one', () => {
  // isPrivateIp is only ever handed a parsed address (assertHostAllowed checks
  // net.isIP first; guardedLookup hands it resolver output). A host name is
  // "not private" here — it is resolved and checked at connect time instead.
  assert.equal(isPrivateIp('example.com'), false)
  assert.equal(isPrivateIp('fe80::1::2'), false)
})

test('assertHostAllowed refuses bracketed and bare private literals, and leaves names alone', () => {
  for (const host of ['127.0.0.1', '[::1]', '[::ffff:127.0.0.1]', '[::ffff:7f00:1]', '[0:0:0:0:0:ffff:127.0.0.1]', '[::ffff:a9fe:a9fe]', '[fe90::1]']) {
    assert.throws(() => assertHostAllowed(host), (e) => e.code === 'EBLOCKED', host)
  }
  // Names are resolved (and checked) by guardedLookup at connect time.
  assert.doesNotThrow(() => assertHostAllowed('example.com'))
  assert.doesNotThrow(() => assertHostAllowed('[2606:4700:4700::1111]'))
})

const lookup = (host, options) =>
  new Promise((resolve, reject) => {
    guardedLookup(host, options, (err, addresses, family) => (err ? reject(err) : resolve({ addresses, family })))
  })

test('guardedLookup refuses a literal private address at connect time', async () => {
  await assert.rejects(lookup('127.0.0.1', { all: true }), (e) => e.code === 'EBLOCKED')
  await assert.rejects(lookup('::1', { all: true }), (e) => e.code === 'EBLOCKED')
  await assert.rejects(lookup('169.254.169.254', {}), (e) => e.code === 'EBLOCKED')
})

test('guardedLookup passes a literal public address through in both shapes', async () => {
  const all = await lookup('8.8.8.8', { all: true })
  assert.deepEqual(all.addresses, [{ address: '8.8.8.8', family: 4 }])

  const one = await lookup('8.8.8.8', {})
  assert.equal(one.addresses, '8.8.8.8')
  assert.equal(one.family, 4)
})

test('safeFetch refuses a private literal before it opens a connection', async () => {
  for (const url of ['http://127.0.0.1:1/', 'http://[::1]:1/', 'http://[::ffff:127.0.0.1]/', 'http://[::ffff:a9fe:a9fe]/', 'http://[fe90::1]/']) {
    await assert.rejects(safeFetch(url, { timeoutMs: 2000 }), (e) => e.code === 'EBLOCKED', url)
  }
})

test('safeFetch only speaks http and https', async () => {
  await assert.rejects(safeFetch('file:///etc/passwd'), /Unsupported protocol/)
  await assert.rejects(safeFetch('ftp://example.com/x'), /Unsupported protocol/)
  await assert.rejects(safeFetch('not a url'), /Invalid URL/)
})
