const router = require('express').Router()
const { toIso } = require('../lib/time')
const { query } = require('../lib/db')
const { requireAuth } = require('../middleware/auth')
const monitorSvc = require('../services/monitors')
const probeSvc = require('../services/probes')
const scheduler = require('../services/probeScheduler')

// Raw pg row → camelCase DTO (the client contract)
function toDto(r) {
  if (!r) return r
  return {
    id: r.id,
    userId: r.user_id,
    name: r.name,
    type: r.type,
    url: r.url,
    method: r.method,
    intervalSec: r.interval_sec,
    timeoutMs: r.timeout_ms,
    retries: r.retries,
    status: r.status,
    healthScore: r.health_score,
    lastProbedAt: toIso(r.last_probed_at),
    createdAt: toIso(r.created_at),
    lastLatencyMs: r.last_latency_ms ?? null,
    latency10mMs: r.latency_10m_ms ?? null,
    openIncidents: r.open_incidents ?? 0,
    // Kinds of the open incidents, e.g. ["drift", "latency"]. Empty when the
    // monitor has none (the aggregate returns NULL).
    openIncidentTypes: r.open_incident_types ?? [],
  }
}

// A monitor change must reach the scheduler now, not at the next refresh tick.
// Fire-and-forget: a refresh failure is logged by the scheduler and never fails
// the request that caused it.
const reschedule = () => {
  Promise.resolve(scheduler.refresh()).catch(() => {})
}

// Every change to Setu's own monitors is recorded in the audit trail (the
// Telemetry remedies change timeout/retries through this route). Fire-and-forget
// for the same reason as reschedule(): the change has already been saved, so a
// failed audit insert must not turn a successful request into a 500.
const auditMonitor = (action, monitorId, payload, userId) => {
  query(
    `INSERT INTO auditlog (entity_type, entity_id, action, actor, payload, user_id)
     VALUES ('monitor', $1, $2, $3, $4::jsonb, $5)`,
    [monitorId, action, userId, JSON.stringify(payload), userId]
  ).catch((e) => console.error(`Failed to record ${action} audit row:`, e.message))
}

// The service accepts camelCase or snake_case for the two numeric settings;
// the audit row always uses the camelCase names the API documents.
const auditUpdate = (monitor, body, userId) => {
  const dto = toDto(monitor)
  const changes = {}
  for (const key of Object.keys(body || {})) {
    const camel = key === 'interval_sec' ? 'intervalSec' : key === 'timeout_ms' ? 'timeoutMs' : key
    changes[camel] = dto[camel]
  }
  auditMonitor('monitor.update', monitor.id, { changes }, userId)
}

// GET /api/monitors — list for authenticated user
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const monitors = await monitorSvc.listFor(req.session.userId)
    res.json(monitors.map(toDto))
  } catch (e) { next(e) }
})

// POST /api/monitors — create
router.post('/', requireAuth, async (req, res, next) => {
  try {
    const monitor = await monitorSvc.create(req.session.userId, req.body)
    reschedule()
    auditMonitor('monitor.create', monitor.id, { name: monitor.name, url: monitor.url, type: monitor.type }, req.session.userId)
    res.status(201).json(toDto(monitor))
  } catch (e) { next(e) }
})

// PATCH /api/monitors/:id — pause / edit name, interval, timeout, retries
router.patch('/:id', requireAuth, async (req, res, next) => {
  try {
    const monitor = await monitorSvc.update(req.params.id, req.body, req.session.userId)
    if (!monitor) return res.status(404).json({ error: 'Monitor not found' })
    reschedule()
    auditUpdate(monitor, req.body, req.session.userId)
    res.json(toDto(monitor))
  } catch (e) { next(e) }
})

// DELETE /api/monitors/:id
router.delete('/:id', requireAuth, async (req, res, next) => {
  try {
    const result = await monitorSvc.delete(req.params.id, req.session.userId)
    if (!result) return res.status(404).json({ error: 'Monitor not found' })
    reschedule()
    auditMonitor('monitor.delete', result.id, { name: result.name, url: result.url }, req.session.userId)
    res.json({ deleted: true })
  } catch (e) { next(e) }
})

// POST /api/monitors/:id/probe — run one probe now
router.post('/:id/probe', requireAuth, async (req, res, next) => {
  try {
    const monitor = await monitorSvc.getById(req.params.id, req.session.userId)
    if (!monitor) return res.status(404).json({ error: 'Monitor not found' })
    const probe = await probeSvc.runProbe(monitor)
    res.json(probe)
  } catch (e) { next(e) }
})

module.exports = router
