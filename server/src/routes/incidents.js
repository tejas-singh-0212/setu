// /api/incidents (Part 2) — list/detail with diagnosis, events, drift context.

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const { query } = require('../lib/db')
const { toIso } = require('../lib/time')
const diagnosisSvc = require('../services/diagnosis')
const suggestionsSvc = require('../services/fixSuggestions')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Filter vocabularies. These are enum columns, so an unknown value would make
// Postgres raise "invalid input value for enum" and the request would fail with
// a 500. Reject it as a 400 instead.
const STATUSES = ['open', 'diagnosing', 'resolved']
const TYPES = ['drift', 'latency', 'error', 'dependency']

function toDto(r) {
  return {
    id: r.id,
    monitorId: r.monitor_id,
    monitorName: r.monitor_name,
    type: r.type,
    severity: r.severity,
    title: r.title,
    probableCause: r.probable_cause,
    status: r.status,
    diagnosis: r.diagnosis,
    openedAt: toIso(r.opened_at),
    closedAt: toIso(r.closed_at),
  }
}

// GET / — filters: type, status, range (7d|30d|all), q (search)
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const { type, status, range = '7d', q } = req.query
    const conds = [`m.user_id = $1`]
    const params = [req.session.userId]

    if (type && type !== 'all') {
      if (!TYPES.includes(type)) return res.status(400).json({ error: 'Invalid type filter' })
      params.push(type)
      conds.push(`i.type = $${params.length}`)
    }
    if (status && status !== 'all') {
      if (status === 'unresolved') {
        // Everything a human still has to deal with: open + diagnosing. The
        // sidebar and /api/health count the same set.
        conds.push(`i.status <> 'resolved'`)
      } else if (!STATUSES.includes(status)) {
        return res.status(400).json({ error: 'Invalid status filter' })
      } else {
        params.push(status)
        conds.push(`i.status = $${params.length}`)
      }
    }
    if (range !== 'all') {
      const days = range === '30d' ? 30 : range === '24h' ? 1 : 7
      conds.push(`i.opened_at >= NOW() - make_interval(days => ${days})`)
    }
    if (q) {
      params.push(`%${q}%`)
      conds.push(`(i.title ILIKE $${params.length} OR i.probable_cause ILIKE $${params.length} OR m.name ILIKE $${params.length})`)
    }

    const where = `WHERE ${conds.join(' AND ')}`
    const { rows } = await query(
      `SELECT i.*, m.name AS monitor_name,
              (i.suggestion IS NOT NULL) AS has_suggestion
       FROM incident i
       JOIN monitor m ON m.id = i.monitor_id
       ${where}
       ORDER BY i.opened_at DESC
       LIMIT 200`,
      params
    )
    res.json(rows.map((r) => ({ ...toDto(r), hasSuggestion: r.has_suggestion })))
  } catch (e) { next(e) }
})

// GET /:id — incident + monitor + events + drift context + suggested fix
router.get('/:id', requireAuth, async (req, res, next) => {
  try {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Incident not found' })

    const incRes = await query(
      `SELECT i.*, m.name AS monitor_name, m.url AS monitor_url, m.type AS monitor_type
       FROM incident i JOIN monitor m ON m.id = i.monitor_id
       WHERE i.id = $1 AND m.user_id = $2`,
      [req.params.id, req.session.userId]
    )
    if (!incRes.rows.length) return res.status(404).json({ error: 'Incident not found' })
    const incident = incRes.rows[0]

    // Rules + LLM diagnosis when missing — started in the background so the
    // page opens straight away. The client polls while diagnosisPending is
    // true; the rules summary is stored whatever happens to the LLM call, and
    // a failure here never fails the request.
    const diagnosisPending = !incident.diagnosis || !incident.diagnosis.summary
    if (diagnosisPending) {
      diagnosisSvc.diagnose(incident).catch((e) => console.error('Diagnosis failed:', e.message))
    }

    const events = await query(
      `SELECT * FROM incidentevent WHERE incident_id = $1 ORDER BY at ASC`,
      [incident.id]
    )

    // Drift context: change event + both schema versions + mapping fixes
    let drift = null
    if (incident.type === 'drift') {
      const detectedEvent = events.rows.find((e) => e.kind === 'detected' && e.payload?.changeId)
      const linkedChangeId =
        typeof detectedEvent?.payload?.changeId === 'string' && UUID.test(detectedEvent.payload.changeId)
          ? detectedEvent.payload.changeId
          : null

      let change = linkedChangeId
        ? await query(`SELECT * FROM changeevent WHERE id = $1 AND monitor_id = $2`, [
            linkedChangeId,
            incident.monitor_id,
          ])
        : { rows: [] }

      if (!change.rows.length) {
        change = await query(
          `SELECT * FROM changeevent WHERE monitor_id = $1 AND detected_at <= $2::timestamptz + INTERVAL '5 minutes'
           ORDER BY detected_at DESC LIMIT 1`,
          [incident.monitor_id, incident.opened_at]
        )
      }
      if (!change.rows.length) {
        change = await query(
          `SELECT * FROM changeevent WHERE monitor_id = $1 ORDER BY detected_at DESC LIMIT 1`,
          [incident.monitor_id]
        )
      }

      if (change.rows.length) {
        const ce = change.rows[0]
        const [oldV, newV] = await Promise.all([
          query(`SELECT * FROM schemaversion WHERE id = $1`, [ce.old_schema_id]),
          query(`SELECT * FROM schemaversion WHERE id = $1`, [ce.new_schema_id]),
        ])
        drift = {
          change: {
            id: ce.id,
            changeType: ce.change_type,
            detectedAt: toIso(ce.detected_at),
          },
          expected: oldV.rows[0] || null,
          detected: newV.rows[0] || null,
          // The classified changes recorded when the drift was detected, so the
          // client shows the same rename / removed / type-changed verdicts the
          // server reached instead of re-deriving them with its own heuristic.
          changes: Array.isArray(detectedEvent?.payload?.changes) ? detectedEvent.payload.changes : null,
        }

        // Contract comparison only. The page reads the stored remedies
        // (Incident.suggestion) and asks for them through POST /:id/suggest,
        // so opening a page never triggers remedy generation.
      }
    }

    res.json({
      incident: toDto(incident),
      monitor: {
        id: incident.monitor_id,
        name: incident.monitor_name,
        url: incident.monitor_url,
        type: incident.monitor_type,
      },
      events: events.rows.map((e) => ({
        id: e.id,
        at: toIso(e.at),
        kind: e.kind,
        actor: e.actor,
        payload: e.payload,
      })),
      // The stored remedies (null until POST /:id/suggest runs).
      suggestion: incident.suggestion ? suggestionsSvc.toDto(incident.suggestion) : null,
      // True while the first diagnosis is being generated in the background.
      diagnosisPending,
      // Read-only contract history for the drift context.
      drift,
    })
  } catch (e) { next(e) }
})

// POST /:id/suggest — generate (or regenerate) the 3 suggested remedies for
// this incident. One LLM call, stored on the incident. Nothing is executed:
// Setu cannot read or modify the upstream codebase, so the output is advice
// for the owning team. Regeneration is rate-limited (429 when exceeded).
router.post('/:id/suggest', requireAuth, async (req, res, next) => {
  try {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Incident not found' })
    const force = req.body?.force === true
    const suggestion = await suggestionsSvc.suggest(req.params.id, req.session.userId, { force })
    res.json({ suggestion })
  } catch (e) {
    if (e.status === 404) return res.status(404).json({ error: 'Incident not found' })
    if (e.status === 429) return res.status(429).json({ error: e.message })
    next(e)
  }
})

// POST /:id/resolve — the human closes the incident once the upstream fix lands.
// Reopen with POST /:id/reopen. These set status only; nothing is executed.
router.post('/:id/resolve', requireAuth, async (req, res, next) => {
  try {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Incident not found' })
    const { rows } = await query(
      `UPDATE incident i SET status = 'resolved', closed_at = NOW()
       FROM monitor m
       WHERE i.id = $1 AND m.id = i.monitor_id AND m.user_id = $2
         AND i.status <> 'resolved'
       RETURNING i.id`,
      [req.params.id, req.session.userId]
    )
    if (!rows.length) {
      // Not ours → 404. Already resolved → idempotent no-op returning the full row.
      const own = await query(
        `SELECT i.*, m.name AS monitor_name FROM incident i JOIN monitor m ON m.id = i.monitor_id
         WHERE i.id = $1 AND m.user_id = $2`,
        [req.params.id, req.session.userId]
      )
      if (!own.rows.length) return res.status(404).json({ error: 'Incident not found' })
      return res.json({ incident: toDto(own.rows[0]) })
    }
    await query(
      `INSERT INTO incidentevent (incident_id, kind, actor, payload)
       VALUES ($1, 'resolved', $2, $3::jsonb)`,
      [req.params.id, req.session.userId, JSON.stringify({ by: 'user' })]
    )
    await query(
      `INSERT INTO auditlog (entity_type, entity_id, action, actor, payload, user_id)
       VALUES ('incident', $1, 'incident.resolve', $2, $3::jsonb, $4)`,
      [req.params.id, req.session.userId, JSON.stringify({ status: 'resolved' }), req.session.userId]
    )
    const refreshed = await query(
      `SELECT i.*, m.name AS monitor_name FROM incident i JOIN monitor m ON m.id = i.monitor_id
       WHERE i.id = $1`,
      [req.params.id]
    )
    res.json({ incident: toDto(refreshed.rows[0]) })
  } catch (e) { next(e) }
})

// POST /:id/reopen — undo an accidental resolve.
router.post('/:id/reopen', requireAuth, async (req, res, next) => {
  try {
    if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'Incident not found' })
    const { rows } = await query(
      `UPDATE incident i SET status = 'open', closed_at = NULL
       FROM monitor m
       WHERE i.id = $1 AND m.id = i.monitor_id AND m.user_id = $2
         AND i.status = 'resolved'
       RETURNING i.id`,
      [req.params.id, req.session.userId]
    )
    if (!rows.length) {
      // Not ours → 404 "not found" (never confirm that the id exists). Ours
      // but still open → the caller asked for something there is nothing to do.
      const own = await query(
        `SELECT 1 FROM incident i JOIN monitor m ON m.id = i.monitor_id
         WHERE i.id = $1 AND m.user_id = $2`,
        [req.params.id, req.session.userId]
      )
      if (!own.rows.length) return res.status(404).json({ error: 'Incident not found' })
      return res.status(404).json({ error: 'Incident is not resolved' })
    }
    await query(
      `INSERT INTO incidentevent (incident_id, kind, actor, payload)
       VALUES ($1, 'reopened', $2, $3::jsonb)`,
      [req.params.id, req.session.userId, JSON.stringify({ by: 'user' })]
    )
    await query(
      `INSERT INTO auditlog (entity_type, entity_id, action, actor, payload, user_id)
       VALUES ('incident', $1, 'incident.reopen', $2, $3::jsonb, $4)`,
      [req.params.id, req.session.userId, JSON.stringify({ status: 'open' }), req.session.userId]
    )
    const refreshed = await query(
      `SELECT i.*, m.name AS monitor_name FROM incident i JOIN monitor m ON m.id = i.monitor_id
       WHERE i.id = $1`,
      [req.params.id]
    )
    res.json({ incident: toDto(refreshed.rows[0]) })
  } catch (e) { next(e) }
})

module.exports = router
