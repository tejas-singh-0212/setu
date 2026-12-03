// Probes service — one scheduled check of a monitor.
//
// A probe resolves DNS, makes the HTTP request through the SSRF-guarded client
// (retrying transient failures with exponential backoff when the monitor asks
// for it), reads the certificate expiry for HTTPS, records the result and
// adjusts the monitor's health score. afterProbe hooks and anomaly detection
// run on the stored row.

const fs = require('fs')
const path = require('path')
const { query, execute, pool } = require('../lib/db')
const anomaly = require('./anomaly')
const dns = require('dns')
const net = require('net')
const tls = require('tls')
const { safeFetch, guardedLookup } = require('../lib/netGuard')
const { clampRetries, backoffMs, isTransientFailure, healthDelta } = require('./probeLogic')

// Load afterProbe hooks (C2 contract): hooks/afterProbe/*.js
// ctx = { monitor, probe, payload, pool }
function loadAfterProbeHooks() {
  const hooksDir = path.join(__dirname, '../hooks/afterProbe')
  try {
    return fs
      .readdirSync(hooksDir)
      .filter((f) => f.endsWith('.js'))
      .map((f) => require(path.join(hooksDir, f)))
  } catch (e) {
    console.error('Failed to load afterProbe hooks:', e)
    return []
  }
}

const afterProbeHooks = loadAfterProbeHooks()

// Maximum response body we buffer for schema extraction (1 MB).
// Real JSON API responses are far smaller; this only guards against pathological
// payloads (huge arrays, binary content) taking the process down.
const MAX_PAYLOAD_BYTES = 1024 * 1024

// Parse the response body so afterProbe hooks can diff the schema.
// Never throws: a missing, oversized or non-JSON body yields null, which hooks
// must treat as "no payload available" rather than as a schema change.
function parsePayload(body, monitor, ok) {
  // Website probes return HTML, which carries no API schema worth diffing.
  if (monitor.type !== 'api') return null
  // An error response is not the contract we monitor; skip it so a 5xx body is
  // never mistaken for schema drift.
  if (!ok || !body) return null
  try {
    return JSON.parse(body)
  } catch (e) {
    return null
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// One HTTP attempt. Never throws: a transport failure comes back as
// statusCode 0 with the error message, so the retry loop can decide what to do.
async function requestOnce(monitor) {
  const start = Date.now()
  try {
    // SSRF-safe: every hop (redirects included) is re-validated and the
    // resolved address is checked at connect time (DNS rebinding). The
    // timeout covers headers AND body, so a stalled body is still aborted.
    const response = await safeFetch(monitor.url, {
      method: monitor.method || 'GET',
      timeoutMs: monitor.timeout_ms || 5000,
      readBody: monitor.type === 'api',
      maxBytes: MAX_PAYLOAD_BYTES,
    })
    return {
      statusCode: response.status,
      latencyMs: response.headersAt - start,
      ok: response.status < 400,
      body: response.body,
      error: '',
    }
  } catch (err) {
    return {
      statusCode: 0,
      latencyMs: Date.now() - start,
      ok: false,
      body: null,
      error: err.message || 'Request failed',
    }
  }
}

// Up to 1 + monitor.retries attempts. Only transient failures are retried, and
// the recorded latency is that of the final attempt — backoff time never
// inflates telemetry.
async function requestWithRetries(monitor) {
  const maxAttempts = 1 + clampRetries(monitor.retries)
  let attempt
  for (let n = 1; n <= maxAttempts; n++) {
    attempt = await requestOnce(monitor)
    attempt.attempts = n
    if (n >= maxAttempts || !isTransientFailure(attempt)) break
    await sleep(backoffMs(n))
  }
  return attempt
}

// Days until the certificate expires, or null when it cannot be read.
function readSslDaysLeft(hostname, port) {
  return new Promise((resolve) => {
    const session = tls.connect({
      host: hostname,
      port,
      servername: net.isIP(hostname) ? undefined : hostname,
      lookup: guardedLookup,
      rejectUnauthorized: false,
    })
    const done = (days) => {
      session.destroy()
      resolve(days)
    }
    session.on('secureConnect', () => {
      const cert = session.getPeerCertificate()
      if (!cert || !cert.valid_to) return done(null)
      const expires = new Date(cert.valid_to)
      if (Number.isNaN(expires.getTime())) return done(null)
      done(Math.ceil((expires - Date.now()) / (1000 * 60 * 60 * 24)))
    })
    session.on('error', () => done(0))
    session.setTimeout(3000, () => done(0))
  })
}

async function runProbe(monitor) {
  const url = new URL(monitor.url)
  const hostname = url.hostname
  const protocol = url.protocol.replace(':', '')

  // DNS check
  let dnsOk = true
  try {
    await new Promise((resolve, reject) => {
      dns.resolve4(hostname, (err) => (err ? reject(err) : resolve()))
    })
  } catch (e) {
    dnsOk = false
  }

  // HTTP/HTTPS request, with retries for transient failures
  const result = await requestWithRetries(monitor)
  const { statusCode, latencyMs, ok, error, attempts } = result
  const responsePayload = parsePayload(result.body, monitor, ok)

  // SSL days left (for HTTPS). Only meaningful once the host has answered.
  let sslDaysLeft = null
  if (protocol === 'https' && statusCode > 0) {
    try {
      sslDaysLeft = await readSslDaysLeft(hostname, Number(url.port) || 443)
    } catch (e) {
      sslDaysLeft = 0
    }
  }

  // Create probe record
  const inserted = await execute(
    `INSERT INTO probe (monitor_id, ok, status_code, latency_ms, schema_ok, error, dns_ok, ssl_days_left, attempts)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
    [monitor.id, ok, statusCode, latencyMs, true, error, dnsOk, sslDaysLeft, attempts]
  )

  // Stamp the probe time and move the health score in ONE statement, so two
  // probes of the same monitor can never overwrite each other's result.
  await execute(
    `UPDATE monitor
     SET last_probed_at = NOW(),
         health_score = LEAST(100, GREATEST(0, health_score + $2))
     WHERE id = $1`,
    [monitor.id, healthDelta({ ok, statusCode, latencyMs })]
  )

  const probe = inserted.rows[0]

  // Run afterProbe hooks (C2 contract)
  // payload is the parsed response body: null for websites, failed probes and
  // non-JSON responses. Hooks must handle null explicitly.
  const ctx = { monitor, probe, payload: responsePayload, pool }
  for (const hook of afterProbeHooks) {
    try {
      await hook.run(ctx)
    } catch (e) {
      console.error(`After-probe hook "${hook.name}" failed:`, e)
    }
  }

  // Run anomaly detection (needs the monitor row, not just the probe)
  try {
    await anomaly.evaluate(probe, monitor)
  } catch (e) {
    console.error(`Anomaly evaluation failed for monitor ${monitor.id}:`, e)
  }

  return probe
}

const RANGE_MS = { '1h': 3600000, '6h': 21600000, '24h': 86400000, '7d': 604800000 }

async function getHistory(monitorId, range = '24h', userId = null) {
  const ms = RANGE_MS[range] || RANGE_MS['24h']
  const from = new Date(Date.now() - ms)

  const result = await query(
    `SELECT p.* FROM probe p
     JOIN monitor m ON m.id = p.monitor_id
     WHERE m.user_id = $1
       AND ($2::uuid IS NULL OR p.monitor_id = $2)
       AND p.at >= $3
     ORDER BY p.at DESC
     LIMIT 500`,
    [userId, monitorId || null, from]
  )
  return result.rows
}

module.exports = { runProbe, getHistory }
