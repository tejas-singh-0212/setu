// /api/history (Part 3, C4) — schema versions + audit trail. Read-only.

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const { query, pool } = require('../lib/db')
const { toIso } = require('../lib/time')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// GET / — { versions, audit }
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const userId = req.session.userId
    const [versions, audit] = await Promise.all([
      query(
        `SELECT sv.id, sv.monitor_id, m.name AS monitor_name, sv.version, sv.schema_json, sv.status, sv.created_at,
                COALESCE(ce.changes, 0)::int AS change_count, ce.change_types, ce.last_detected_at
         FROM schemaversion sv
         JOIN monitor m ON m.id = sv.monitor_id
         LEFT JOIN LATERAL (
           SELECT COUNT(*) AS changes, array_agg(DISTINCT change_type::text) AS change_types,
                  MAX(detected_at) AS last_detected_at
           FROM changeevent WHERE new_schema_id = sv.id
         ) ce ON true
         WHERE m.user_id = $1
         ORDER BY m.name, sv.created_at, sv.version`,
        [userId]
      ),
      query(
        `SELECT a.id, a.entity_type, a.entity_id, a.action, a.actor, a.timestamp, a.payload,
                COALESCE(u.name, a.actor) AS actor_name
         FROM auditlog a
         LEFT JOIN "User" u ON u.id::text = a.actor
         WHERE a.user_id = $1
         ORDER BY a.timestamp DESC LIMIT 50`,
        [userId]
      ),
    ])
    res.json({
      versions: versions.rows.map((r) => ({
        id: r.id,
        monitorId: r.monitor_id,
        monitorName: r.monitor_name,
        version: r.version,
        schema: r.schema_json,
        status: r.status,
        createdAt: toIso(r.created_at),
        changeCount: r.change_count,
        changeTypes: r.change_types || [],
        lastDetectedAt: toIso(r.last_detected_at),
      })),
      audit: audit.rows.map((r) => ({
        id: r.id,
        entityType: r.entity_type,
        entityId: r.entity_id,
        action: r.action,
        actor: r.actor,
        actorName: r.actor_name,
        timestamp: toIso(r.timestamp),
        payload: r.payload,
      })),
    })
  } catch (e) { next(e) }
})

// NOTE: the old POST /rollback/:versionId endpoint was removed with the
// apply/rollback machinery. Setu cannot modify the upstream codebase, so it
// cannot roll a contract back either — History is read-only.

module.exports = router
