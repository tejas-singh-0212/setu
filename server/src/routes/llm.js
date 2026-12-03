// /api/llm — GET /status for the Settings page. No secrets ever leave this
// endpoint: the Groq key stays in the server environment.

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const llm = require('../services/llm')

router.get('/status', requireAuth, (req, res) => {
  const configured = llm.isConfigured()
  res.json({
    configured,
    model: llm.modelLabel(),
    provider: configured ? 'Groq' : null,
    modelId: configured ? llm.modelId() : null,
    // A real reachability probe is deferred; "configured" means the key is set.
    healthy: configured,
  })
})

module.exports = router
