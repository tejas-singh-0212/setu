// DNS check (Part 3) — does the host resolve, and to which addresses?
// Returns { dnsOk, upstreamHosts } where upstreamHosts = { hosts: [host], addresses: [...] }.

const dns = require('dns').promises
const net = require('net')

const TIMEOUT_MS = 5000

function withTimeout(promise, ms) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('DNS timeout')), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

async function checkDns(host) {
  // A literal IP needs no lookup at all.
  if (net.isIP(host)) return { dnsOk: true, upstreamHosts: { hosts: [host], addresses: [host] } }
  try {
    // dns.lookup (the system resolver) answers for A and AAAA records, so an
    // IPv6-only host is not reported as a DNS failure.
    const found = await withTimeout(dns.lookup(host, { all: true }), TIMEOUT_MS)
    return {
      dnsOk: found.length > 0,
      upstreamHosts: { hosts: [host], addresses: found.map((a) => a.address) },
    }
  } catch (e) {
    return { dnsOk: false, upstreamHosts: { hosts: [host], addresses: [], error: e.code || e.message } }
  }
}

module.exports = { checkDns }
