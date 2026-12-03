// Monitors CRUD service — uses pg pool for database operations

const dns = require('dns').promises
const net = require('net')
const { query, execute } = require('../lib/db')
const settingsSvc = require('./settings')

const { isPrivateIp } = require('../lib/netGuard')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUuid = (v) => typeof v === 'string' && UUID.test(v)

// ---------- SSRF guard: monitor URLs must be public http(s) targets ----------
// First line of defence at creation (clear 400 for the user). Probes enforce
// the same rule again at connect time and on every redirect hop
// (lib/netGuard.safeFetch), which also covers DNS rebinding.

function badRequest(message) {
  const e = new Error(message)
  e.status = 400
  return e
}

async function assertPublicUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) throw badRequest('URL is required')
  let u
  try {
    u = new URL(rawUrl.trim())
  } catch {
    throw badRequest('Invalid URL — include the full address (https://…)')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw badRequest('Only http:// and https:// URLs are allowed')
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (
    host === 'localhost' || host.endsWith('.localhost') ||
    host.endsWith('.local') || host.endsWith('.internal') ||
    host.endsWith('.lan')
  ) {
    throw badRequest('Internal hosts are not allowed')
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) throw badRequest('Private or metadata addresses are not allowed')
  } else {
    let addrs
    try {
      addrs = await dns.lookup(host, { all: true })
    } catch {
      throw badRequest(`Could not resolve host "${host}"`)
    }
    if (addrs.some((a) => isPrivateIp(a.address))) {
      throw badRequest('Host resolves to a private or metadata address')
    }
  }
  return u.toString()
}

// ---------- Field validation ----------
// Bad input must be a 400, never a 500 from pg. The limits match what the
// scheduler and the prober can actually honour (services/probeLogic.js).

const LIMITS = {
  intervalSec: { min: 10, max: 86400 },
  timeoutMs: { min: 500, max: 60000 },
  retries: { min: 0, max: 5 },
}

function intInRange(label, value, { min, max }) {
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) {
    throw badRequest(`${label} must be an integer between ${min} and ${max}`)
  }
  return n
}

function validName(value) {
  if (typeof value !== 'string' || !value.trim()) throw badRequest('name must be a non-empty string')
  return value.trim().slice(0, 255)
}

function validStatus(value) {
  if (value !== 'active' && value !== 'paused') throw badRequest('status must be "active" or "paused"')
  return value
}

// Editable columns and the validator each one goes through.
const EDITABLE = {
  name: validName,
  interval_sec: (v) => intInRange('intervalSec', v, LIMITS.intervalSec),
  timeout_ms: (v) => intInRange('timeoutMs', v, LIMITS.timeoutMs),
  retries: (v) => intInRange('retries', v, LIMITS.retries),
  status: validStatus,
}

// The API speaks camelCase; the table speaks snake_case. Accept both.
const ALIASES = { intervalSec: 'interval_sec', timeoutMs: 'timeout_ms' }

async function listFor(userId) {
  const result = await query(
    `SELECT m.*,
            lp.latency_ms AS last_latency_ms,
            avg10.avg_latency_ms AS latency_10m_ms,
            li.open_incidents AS open_incidents,
            li.open_incident_types AS open_incident_types
     FROM monitor m
     LEFT JOIN LATERAL (
       SELECT latency_ms FROM probe WHERE monitor_id = m.id ORDER BY at DESC LIMIT 1
     ) lp ON true
     LEFT JOIN LATERAL (
       SELECT AVG(latency_ms)::int AS avg_latency_ms FROM probe
       WHERE monitor_id = m.id AND at >= NOW() - INTERVAL '10 minutes'
     ) avg10 ON true
     LEFT JOIN LATERAL (
       -- Per monitor: how many incidents are still open, and of which kinds.
       -- The list page needs the kinds to label the row (drift / latency /
       -- error / dependency) without a second query per row. Cast to text[]:
       -- an array of an enum type comes back from pg as its literal string
       -- ("{drift,latency}") instead of a JS array.
       SELECT COUNT(*)::int AS open_incidents,
              ARRAY_AGG(DISTINCT type::text) AS open_incident_types
       FROM incident
       WHERE monitor_id = m.id AND status <> 'resolved'
     ) li ON true
     WHERE m.user_id = $1
     ORDER BY m.created_at, m.name`,
    [userId]
  )
  return result.rows
}

async function create(userId, data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw badRequest('Body must be a JSON object')
  }
  const name = validName(data.name)
  const type = data.type || 'website'
  if (!['website', 'api'].includes(type)) throw badRequest('type must be "website" or "api"')
  const method = String(data.method || 'GET').toUpperCase()
  // Monitors are passive probes: only safe, non-mutating methods. A monitor
  // fires automatically on a schedule (with retries), so state-changing
  // methods (PUT/PATCH/DELETE) could mutate the target by accident.
  if (!['GET', 'POST'].includes(method)) {
    throw badRequest('Only GET and POST methods are supported for monitors')
  }

  // Validate every field the caller supplied first, so a bad request fails
  // fast: it never waits on a DNS lookup, and never depends on the database
  // being reachable.
  const intervalGiven = data.intervalSec !== undefined && data.intervalSec !== null
  const intervalSec = intervalGiven ? intInRange('intervalSec', data.intervalSec, LIMITS.intervalSec) : null
  const timeoutMs =
    data.timeoutMs === undefined || data.timeoutMs === null
      ? 5000
      : intInRange('timeoutMs', data.timeoutMs, LIMITS.timeoutMs)
  const retries =
    data.retries === undefined || data.retries === null
      ? 0
      : intInRange('retries', data.retries, LIMITS.retries)
  const status = data.status === undefined ? 'active' : validStatus(data.status)

  const url = await assertPublicUrl(data.url) // SSRF guard (the one network step)

  // New monitors default to the user's Settings → Telemetry → probe interval
  let resolvedInterval = intervalSec
  if (resolvedInterval === null) {
    const defaultInterval = Number(await settingsSvc.getSetting('probeIntervalDefault', userId)) || 60
    resolvedInterval = intInRange('intervalSec', defaultInterval, LIMITS.intervalSec)
  }

  const result = await execute(
    `INSERT INTO monitor (user_id, name, type, url, method, interval_sec, timeout_ms, retries, status, health_score)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 100) RETURNING *`,
    [userId, name, type, url, method, resolvedInterval, timeoutMs, retries, status]
  )
  return result.rows[0]
}

// update(id, data, userId) → updated row, or null when the monitor is not this
// user's (the route turns null into 404). Invalid input throws a 400.
async function update(id, data, userId) {
  // A non-UUID id must not reach pg (it would be a 500, not a 404).
  if (!isUuid(id)) return null
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw badRequest('Body must be a JSON object')
  }

  const updateData = {}
  for (const [key, value] of Object.entries(data)) {
    // hasOwn, not `in`: "toString", "constructor" and friends are inherited
    // from Object.prototype and would otherwise pass as editable columns and
    // reach the UPDATE statement.
    const column = Object.hasOwn(ALIASES, key) ? ALIASES[key] : key
    if (!Object.hasOwn(EDITABLE, column)) {
      // Silent no-ops are worse than an error: the caller thinks it changed something.
      throw badRequest(`${key} is not an editable field (name, intervalSec, timeoutMs, retries, status)`)
    }
    updateData[column] = EDITABLE[column](value)
  }
  if (Object.keys(updateData).length === 0) {
    throw badRequest('No editable fields provided (name, intervalSec, timeoutMs, retries, status)')
  }

  // Build dynamic update query — id and user_id bind at the END, each its own index
  const setCols = Object.keys(updateData).map((key, idx) => `${key} = $${idx + 1}`).join(', ')
  const values = Object.values(updateData)
  values.push(id, userId)
  const idIdx = values.length - 1
  const userIdIdx = values.length

  const result = await query(
    `UPDATE monitor SET ${setCols} WHERE id = $${idIdx} AND user_id = $${userIdIdx} RETURNING *`,
    values
  )
  return result.rows[0] || null
}

async function deleteMon(id, userId) {
  if (!isUuid(id)) return null
  const result = await query(
    'DELETE FROM monitor WHERE id = $1 AND user_id = $2 RETURNING *',
    [id, userId]
  )
  return result.rows[0] || null
}

async function getById(id, userId) {
  if (!isUuid(id)) return null
  const result = await query('SELECT * FROM monitor WHERE id = $1 AND user_id = $2', [id, userId])
  return result.rows[0] || null
}

module.exports = { listFor, create, update, delete: deleteMon, getById, assertPublicUrl, LIMITS, isUuid }
