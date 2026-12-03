// GET /api/reports?range=7d|30d|90d (Part 3) — stats, suggestion coverage, incident history.

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const reports = require('../services/reports')

router.get('/', requireAuth, async (req, res, next) => {
  try {
    const range = req.query.range || '7d'
    // hasOwn, not `in`: "constructor" and friends exist on every object and
    // would otherwise pass the check and reach the query as a number of days.
    if (!Object.hasOwn(reports.RANGE_DAYS, range)) {
      return res.status(400).json({ error: `range must be one of ${Object.keys(reports.RANGE_DAYS).join(', ')}` })
    }
    res.json(await reports.build(range, req.session.userId))
  } catch (e) { next(e) }
})

module.exports = router
