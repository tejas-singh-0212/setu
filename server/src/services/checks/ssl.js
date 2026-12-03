// SSL check (Part 3) — reads the peer certificate on :443.
// Returns { sslIssuer, sslExpiresAt, sslDaysLeft }; on any failure all three are null.

const net = require('net')
const tls = require('tls')
const { guardedLookup, assertHostAllowed } = require('../../lib/netGuard')

const TIMEOUT_MS = 5000
const DAY_MS = 24 * 60 * 60 * 1000

const EMPTY = { sslIssuer: null, sslExpiresAt: null, sslDaysLeft: null }

function issuerName(issuer) {
  if (!issuer) return null
  return issuer.O || issuer.CN || null
}

// Whole days until a certificate expires, rounded up: one with 12 hours left
// has not expired yet and must not read as "0 days". Shared with the prober
// (services/probes.js) so the two can never disagree at a threshold boundary.
function daysUntil(expiresAt) {
  return Math.ceil((new Date(expiresAt).getTime() - Date.now()) / DAY_MS)
}

function checkSsl(host, port = 443) {
  return new Promise((resolve) => {
    let settled = false
    const done = (result) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(result)
    }

    try {
      assertHostAllowed(host) // literal private IPs skip `lookup`
    } catch {
      settled = true
      return resolve(EMPTY)
    }
    const socket = tls.connect({
      host,
      port,
      servername: net.isIP(host) ? undefined : host,
      lookup: guardedLookup, // refuses private/metadata addresses at connect time
      rejectUnauthorized: false,
    })
    socket.setTimeout(TIMEOUT_MS, () => done(EMPTY))
    socket.on('error', () => done(EMPTY))
    socket.on('secureConnect', () => {
      const cert = socket.getPeerCertificate()
      if (!cert || !cert.valid_to) return done(EMPTY)
      const expiresAt = new Date(cert.valid_to)
      if (Number.isNaN(expiresAt.getTime())) return done(EMPTY)
      done({
        sslIssuer: issuerName(cert.issuer),
        sslExpiresAt: expiresAt,
        sslDaysLeft: daysUntil(expiresAt),
      })
    })
  })
}

module.exports = { checkSsl, daysUntil }
