// Probes routes — probe history for charts

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const probeSvc = require('../services/probes')

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// GET /api/probes?monitor=&range=
router.get('/', requireAuth, async (req, res, next) => {
  try {
    const monitorId = req.query.monitor || null
    const range = req.query.range || '24h'
    // Both values are bound to Postgres: an unknown range used to be read off
    // Object.prototype, and a non-UUID monitor id made the uuid cast raise a
    // 500. Reject both as a 400 before the query.
    if (monitorId && !UUID.test(monitorId)) return res.status(400).json({ error: 'Invalid monitor id' })
    if (!Object.hasOwn(probeSvc.RANGE_MS, range)) {
      return res.status(400).json({ error: `range must be one of ${Object.keys(probeSvc.RANGE_MS).join(', ')}` })
    }
    const history = await probeSvc.getHistory(monitorId, range, req.session.userId)
    res.json(history)
  } catch (e) { next(e) }
})

module.exports = router
