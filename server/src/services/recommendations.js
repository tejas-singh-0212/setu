// Recommendations service (Part 2) — acknowledge/dismiss. Acknowledging a card
// records that a human has read it; nothing is executed against any upstream.
// Rows are per user AND derived from that user's own data: every list adds
// the cards THEIR monitors/incidents/dependency checks justify, so two
// accounts never see the same set (an account with no data sees none).

const { query } = require('../lib/db')
const { withAdvisoryLock } = require('../lib/advisoryLock')
const { toIso } = require('../lib/time')

function toDto(r, monitorName) {
  return {
    id: r.id,
    monitorId: r.monitor_id,
    monitorName: monitorName || null,
    title: r.title,
    why: r.why,
    action: r.action,
    source: r.source,
    status: r.status,
    createdAt: toIso(r.created_at),
  }
}

// Derive recommendation cards from this user's actual state (max 4).
async function buildFor(userId) {
  const recs = []
  const push = (r) => {
    if (recs.length < 4 && !recs.some((x) => x.title === r.title)) recs.push(r)
  }

  // 1. Open drift incident → field-remap recommendation
  const drift = await query(
    `SELECT i.title, i.probable_cause, m.id AS monitor_id, m.name
     FROM incident i JOIN monitor m ON m.id = i.monitor_id
     WHERE m.user_id = $1 AND i.type = 'drift' AND i.status <> 'resolved'
     ORDER BY i.opened_at DESC LIMIT 1`,
    [userId]
  )
  if (drift.rows[0]) {
    const d = drift.rows[0]
    push({
      monitorId: d.monitor_id,
      title: `Remap drifted fields for ${d.name}`,
      why: d.probable_cause || d.title,
      action: { kind: 'transform', fix: 'remap drifted fields' },
      source: 'incident',
    })
  }

  // 2. Open latency incident → retry with backoff
  const lat = await query(
    `SELECT i.title, i.probable_cause, m.id AS monitor_id, m.name
     FROM incident i JOIN monitor m ON m.id = i.monitor_id
     WHERE m.user_id = $1 AND i.type = 'latency' AND i.status <> 'resolved'
     ORDER BY i.opened_at DESC LIMIT 1`,
    [userId]
  )
  if (lat.rows[0]) {
    const l = lat.rows[0]
    push({
      monitorId: l.monitor_id,
      title: `Add retry with exponential backoff to ${l.name} monitor`,
      why: l.probable_cause || l.title,
      action: { kind: 'retry', retries: 2, backoff: 'exponential' },
      source: 'telemetry',
    })
  }

  // 3. Latest dependency check with SSL expiring ≤ 14 days → renew reminder
  const ssl = await query(
    `SELECT dc.ssl_days_left, m.id AS monitor_id, m.name,
            dc.upstream_hosts -> 'hosts' ->> 0 AS host
     FROM monitor m
     JOIN LATERAL (
       SELECT * FROM dependencycheck WHERE monitor_id = m.id ORDER BY at DESC LIMIT 1
     ) dc ON true
     WHERE m.user_id = $1 AND dc.ssl_days_left IS NOT NULL AND dc.ssl_days_left <= 14
     ORDER BY dc.ssl_days_left ASC
     LIMIT 1`,
    [userId]
  )
  if (ssl.rows[0]) {
    const s = ssl.rows[0]
    push({
      monitorId: s.monitor_id,
      title: `Renew SSL certificate for ${s.host || s.name}`,
      why: `Expires in ${s.ssl_days_left} days (from dependencies)`,
      action: { kind: 'ssl_renew' },
      source: 'dependency',
    })
  }

  // 4. A website monitor with no open incident AND no anomaly in the last
  // 7 days → interval tuning. The count is real: a monitor that had a burst
  // this week should not be probed less often.
  const site = await query(
    `SELECT m.id, m.name,
            (SELECT COUNT(*)::int FROM incident i
             WHERE i.monitor_id = m.id AND i.opened_at >= NOW() - INTERVAL '7 days') AS anomalies_7d
     FROM monitor m
     WHERE m.user_id = $1 AND m.type = 'website'
       AND NOT EXISTS (
         SELECT 1 FROM incident i
         WHERE i.monitor_id = m.id AND i.status <> 'resolved'
       )
     ORDER BY m.created_at, m.name`,
    [userId]
  )
  const calm = site.rows.find((r) => r.anomalies_7d === 0)
  if (calm) {
    push({
      monitorId: calm.id,
      title: `Extend probe interval for ${calm.name} to 2 minutes`,
      why: `0 anomalies on ${calm.name} in 7 days; cuts noise`,
      action: { kind: 'interval', intervalSec: 120 },
      source: 'telemetry',
    })
  }

  return recs
}

// Cards are derived on every load: whatever the account's current state
// justifies and that is not on the list yet is added. Existing rows are never
// touched here — a card stays until the user marks it as read or dismisses it,
// so reminders created from the Dependencies page are never removed either.
// The lock keeps two simultaneous loads from inserting the same card twice.
async function sync(userId) {
  const [existing, recs] = await Promise.all([
    query(`SELECT title FROM recommendation WHERE user_id = $1`, [userId]),
    buildFor(userId),
  ])
  const titles = new Set(existing.rows.map((r) => r.title))
  const missing = recs.filter((rec) => !titles.has(rec.title))
  if (!missing.length) return

  await withAdvisoryLock(`recommendations:${userId}`, async (client) => {
    const again = await client.query(`SELECT title FROM recommendation WHERE user_id = $1`, [userId])
    const have = new Set(again.rows.map((r) => r.title))
    for (const rec of missing) {
      if (have.has(rec.title)) continue
      await client.query(
        `INSERT INTO recommendation (monitor_id, user_id, title, why, action, source, status)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'open')`,
        [rec.monitorId, userId, rec.title, rec.why, JSON.stringify(rec.action), rec.source]
      )
    }
  })
}

async function list(userId) {
  await sync(userId)
  const { rows } = await query(
    `SELECT r.*, m.name AS monitor_name
     FROM recommendation r
     LEFT JOIN monitor m ON m.id = r.monitor_id
     WHERE r.user_id = $1
     ORDER BY (r.status = 'open') DESC, r.created_at DESC`,
    [userId]
  )
  return rows.map((r) => toDto(r, r.monitor_name))
}

// acknowledge → status open→acknowledged. A card is a note, not a task the
// product can carry out: Setu never executes a recommendation against the
// upstream. The verb is the whole story, so the route and the method match it.
async function acknowledge(id, userId) {
  const { rows } = await query(`SELECT * FROM recommendation WHERE id = $1 AND user_id = $2`, [id, userId])
  if (!rows.length) {
    const e = new Error('Recommendation not found')
    e.status = 404
    throw e
  }
  const rec = rows[0]
  if (rec.status !== 'open') {
    const e = new Error(`Recommendation is already ${rec.status}`)
    e.status = 409
    throw e
  }

  await query(`UPDATE recommendation SET status = 'acknowledged' WHERE id = $1 AND user_id = $2`, [id, userId])
  return toDto({ ...rec, status: 'acknowledged' })
}

async function dismiss(id, userId) {
  const { rows } = await query(`SELECT * FROM recommendation WHERE id = $1 AND user_id = $2`, [id, userId])
  if (!rows.length) {
    const e = new Error('Recommendation not found')
    e.status = 404
    throw e
  }
  await query(`UPDATE recommendation SET status = 'dismissed' WHERE id = $1 AND user_id = $2`, [id, userId])
  return toDto({ ...rows[0], status: 'dismissed' })
}

// Create (used by dependencies /remind and future LLM runs)
async function create({ monitorId = null, title, why, action = {}, source = 'telemetry' }, userId) {
  if (monitorId) {
    const m = await query(`SELECT id FROM monitor WHERE id = $1 AND user_id = $2`, [monitorId, userId])
    if (!m.rows.length) {
      const e = new Error('Monitor not found')
      e.status = 404
      throw e
    }
  }
  if (typeof title !== 'string' || !title.trim() || typeof why !== 'string' || !why.trim()) {
    const e = new Error('title and why must be non-empty strings')
    e.status = 400
    throw e
  }
  if (!['telemetry', 'dependency', 'incident', 'llm'].includes(source)) {
    const e = new Error('Invalid source')
    e.status = 400
    throw e
  }
  if (!action || typeof action !== 'object' || Array.isArray(action)) action = {}
  const { rows } = await query(
    `INSERT INTO recommendation (monitor_id, user_id, title, why, action, source, status)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'open') RETURNING *`,
    [monitorId, userId, title.trim().slice(0, 500), why.trim(), JSON.stringify(action), source]
  )
  return toDto(rows[0])
}

module.exports = { list, acknowledge, dismiss, create, sync }
