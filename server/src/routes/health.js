// GET /api/health — dashboard aggregates (context.md §5.3)
//
// Two statements, not nine. The dashboard is the first thing a signed-in user
// sees and every statement is a round trip to the database: nine in parallel
// took nine connections at once, and with the database in another region the
// slowest one decided when the page appeared. The aggregates are scalar
// subqueries in one statement; the two incident feeds are one UNION.

const router = require('express').Router()
const { toIso } = require('../lib/time')
const { requireAuth } = require('../middleware/auth')
const { query } = require('../lib/db')

const TIME_UNITS = [
  ['day', 86400000],
  ['hour', 3600000],
  ['minute', 60000],
  ['second', 1000],
]

function timeAgo(iso) {
  if (!iso) return '—'
  const diff = Date.now() - new Date(iso).getTime()
  if (diff < 0) return 'just now'
  for (const [unit, ms] of TIME_UNITS) {
    if (diff >= ms) {
      const n = Math.floor(diff / ms)
      return `${n} ${unit}${n === 1 ? '' : 's'} ago`
    }
  }
  return 'just now'
}

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const userId = req.session.userId
    const [agg, feed] = await Promise.all([
      query(
        `SELECT
           (SELECT COUNT(*)::int FROM monitor WHERE user_id = $1) AS total,
           (SELECT COUNT(*)::int FROM monitor WHERE user_id = $1 AND type = 'api') AS api,
           (SELECT COUNT(*)::int FROM monitor WHERE user_id = $1 AND type = 'website') AS website,
           (SELECT COUNT(*)::int FROM incident i
              JOIN monitor m ON m.id = i.monitor_id
              WHERE m.user_id = $1 AND i.status <> 'resolved') AS open_incidents,
           (SELECT COALESCE(AVG(health_score), 0)::int FROM monitor
              WHERE user_id = $1 AND last_probed_at IS NOT NULL) AS avg_health,
           (SELECT COALESCE(AVG(p.latency_ms), 0)::int FROM probe p
              JOIN monitor m ON m.id = p.monitor_id
              WHERE m.user_id = $1 AND p.at >= NOW() - INTERVAL '24 hours' AND p.ok = true) AS avg_response,
           (SELECT COALESCE(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY p.latency_ms), 0)::int
              FROM probe p JOIN monitor m ON m.id = p.monitor_id
              WHERE m.user_id = $1 AND p.at >= NOW() - INTERVAL '24 hours' AND p.ok = true) AS p99,
           (SELECT MAX(last_probed_at) FROM monitor WHERE user_id = $1) AS last_probe_at,
           (SELECT COUNT(*)::int FROM (
              SELECT DISTINCT dc.monitor_id FROM dependencycheck dc
              JOIN monitor m ON m.id = dc.monitor_id
              WHERE m.user_id = $1
                AND dc.id = (
                  SELECT id FROM dependencycheck WHERE monitor_id = dc.monitor_id ORDER BY at DESC LIMIT 1
                ) AND (dc.dns_ok = false OR dc.rate_limited = true OR (dc.ssl_days_left IS NOT NULL AND dc.ssl_days_left <= 14))
           ) t) AS dep_warnings`,
        [userId]
      ),
      // Up to five unresolved incidents, plus the one most recently resolved by
      // a human. 'kind' tells the two apart; the resolved row is last.
      query(
        `(SELECT i.id, i.title, i.type, i.severity, i.status, i.probable_cause, i.opened_at,
                 NULL::timestamptz AS closed_at, m.id AS monitor_id, m.name AS monitor_name, 'incident' AS kind
          FROM incident i
          JOIN monitor m ON m.id = i.monitor_id
          WHERE m.user_id = $1 AND i.status <> 'resolved'
          ORDER BY i.opened_at DESC
          LIMIT 5)
         UNION ALL
         (SELECT i.id, i.title, i.type, i.severity, i.status, NULL::text AS probable_cause, i.opened_at,
                 i.closed_at, m.id AS monitor_id, m.name AS monitor_name, 'resolved' AS kind
          FROM incident i
          JOIN monitor m ON m.id = i.monitor_id
          WHERE m.user_id = $1 AND i.status = 'resolved' AND i.closed_at >= NOW() - INTERVAL '6 hours'
          ORDER BY i.closed_at DESC
          LIMIT 1)`,
        [userId]
      ),
    ])

    const a = agg.rows[0]

    const openFeed = feed.rows
      .filter((r) => r.kind === 'incident')
      .map((r) => ({
        id: r.id,
        title: r.title,
        type: r.type,
        severity: r.severity,
        status: r.status,
        probableCause: r.probable_cause,
        monitorId: r.monitor_id,
        monitorName: r.monitor_name,
        openedAt: toIso(r.opened_at),
        time: timeAgo(r.opened_at),
        kind: 'incident',
      }))

    // A resolved incident is a human's decision, not something Setu executed.
    const resolved = feed.rows.find((r) => r.kind === 'resolved')
    if (resolved) {
      openFeed.push({
        id: resolved.id,
        title: `Marked resolved on ${resolved.monitor_name}`,
        type: resolved.type,
        severity: 'ok',
        status: 'resolved',
        probableCause: null,
        monitorId: resolved.monitor_id,
        monitorName: resolved.monitor_name,
        openedAt: toIso(resolved.closed_at),
        time: timeAgo(resolved.closed_at),
        kind: 'resolved',
      })
    }

    res.json({
      monitorCount: { total: a.total, api: a.api, website: a.website },
      openIncidents: a.open_incidents,
      avgHealthScore: a.avg_health,
      avgResponseTime: a.avg_response,
      p99ResponseTime: a.p99,
      dependencyWarningCount: a.dep_warnings,
      lastProbeAt: toIso(a.last_probe_at),
      recentIncidents: openFeed,
    })
  } catch (e) {
    next(e)
  }
})

module.exports = router
