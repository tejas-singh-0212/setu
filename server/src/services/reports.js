// Reports service (Part 3) — aggregation queries for GET /api/reports.

const { query } = require('../lib/db')
const { toIso } = require('../lib/time')

const RANGE_DAYS = { '7d': 7, '30d': 30, '90d': 90 }

// Setu suggests fixes; it never executes them, so there is no success rate to
// measure. What we can report honestly: how many incidents were raised, how
// many have a tentative fix attached, and how many a human has resolved.

async function stats(days, userId) {
  const { rows } = await query(
    `WITH inc AS (
       SELECT i.* FROM incident i
       JOIN monitor m ON m.id = i.monitor_id
       WHERE m.user_id = $2 AND i.opened_at >= NOW() - make_interval(days => $1)
     )
     SELECT
       (SELECT COUNT(*) FROM inc)::int AS incidents,
       (SELECT COUNT(*) FROM inc WHERE status = 'resolved')::int AS resolved,
       (SELECT COUNT(*) FROM inc WHERE status = 'resolved'
          AND id IN (SELECT incident_id FROM incidentevent WHERE kind = 'resolved'))::int AS resolved_by_user,
       (SELECT COUNT(*) FROM inc WHERE suggestion IS NOT NULL)::int AS with_suggestion,
       (SELECT AVG(EXTRACT(EPOCH FROM (closed_at - opened_at)) / 60) FROM inc
          WHERE status = 'resolved' AND closed_at IS NOT NULL) AS mttr_minutes`,
    [days, userId]
  )
  const r = rows[0]
  return {
    incidents: r.incidents,
    resolved: r.resolved,
    resolvedByUser: r.resolved_by_user,
    withSuggestion: r.with_suggestion,
    mttrMinutes: r.mttr_minutes === null ? null : Math.round(Number(r.mttr_minutes) * 10) / 10,
  }
}

async function coverage(days, userId) {
  const { rows } = await query(
    `SELECT
       COUNT(*)::int AS incidents,
       COUNT(*) FILTER (WHERE i.suggestion IS NOT NULL)::int AS with_suggestion,
       COUNT(*) FILTER (WHERE i.suggestion->>'source' = 'llm')::int AS from_llm
     FROM incident i
     JOIN monitor m ON m.id = i.monitor_id
     WHERE m.user_id = $2 AND i.opened_at >= NOW() - make_interval(days => $1)`,
    [days, userId]
  )
  const { incidents, with_suggestion, from_llm } = rows[0]
  return {
    incidents,
    withSuggestion: with_suggestion,
    fromLlm: from_llm,
    coverage: incidents ? Math.round((with_suggestion / incidents) * 100) : 0,
  }
}

// First remedy of a stored set, or the single suggestion itself on older rows.
function topRemedy(suggestion) {
  if (Array.isArray(suggestion.remedies)) return suggestion.remedies[0] || null
  return suggestion
}

async function history(days, userId) {
  const { rows } = await query(
    `SELECT i.id, i.opened_at, i.closed_at, i.type, i.severity, i.status, i.title,
            i.probable_cause, i.diagnosis, i.suggestion, m.id AS monitor_id, m.name AS monitor_name
     FROM incident i
     JOIN monitor m ON m.id = i.monitor_id
     WHERE m.user_id = $2 AND i.opened_at >= NOW() - make_interval(days => $1)
     ORDER BY i.opened_at DESC`,
    [days, userId]
  )
  return rows.map((r) => {
    const diagnosis =
      (r.diagnosis && (r.diagnosis.summary || r.diagnosis.rootCause)) || r.probable_cause || null
    return {
      id: r.id,
      openedAt: toIso(r.opened_at),
      closedAt: toIso(r.closed_at),
      monitorId: r.monitor_id,
      monitorName: r.monitor_name,
      type: r.type,
      severity: r.severity,
      status: r.status,
      title: r.title,
      diagnosis,
      // What was suggested (the top remedy of the set), and whether a human
      // has closed it. Older rows hold a single suggestion, newer ones a list.
      suggestedFix: r.suggestion
        ? {
            kind: topRemedy(r.suggestion)?.kind || null,
            title: topRemedy(r.suggestion)?.title || null,
            source: r.suggestion.source || 'rules',
            count: Array.isArray(r.suggestion.remedies) ? r.suggestion.remedies.length : 1,
          }
        : null,
      durationMinutes: r.closed_at
        ? Math.round(((new Date(r.closed_at) - new Date(r.opened_at)) / 60000) * 10) / 10
        : null,
    }
  })
}

async function build(range = '7d', userId) {
  const days = RANGE_DAYS[range]
  const [s, c, h] = await Promise.all([stats(days, userId), coverage(days, userId), history(days, userId)])
  return { range, stats: s, coverage: c, history: h }
}

module.exports = { RANGE_DAYS, build }
