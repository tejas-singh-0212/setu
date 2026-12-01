// /api/llm (Part 2, C4) — GET /status for the Settings page + RAG badges.
// No secrets ever leave this endpoint.

const router = require('express').Router()
const { requireAuth } = require('../middleware/auth')
const llm = require('../services/llm')
const rag = require('../services/rag')
const ragPipeline = require('../services/ragPipeline')

function providerLabel(configured) {
  if (!configured) return null
  const model = (process.env.LLM_MODEL || '').toLowerCase()
  if (model.includes('qwen')) return 'Qwen via free inference API'
  if (!model || model.includes('llama')) return 'Llama via free inference API'
  return 'OSS model via free inference API'
}

router.get('/status', requireAuth, async (req, res, next) => {
  try {
    const configured = llm.isConfigured()
    const settings = require('../services/settings')
    const ragEnabled = (await settings.getSetting('ragEnabled', req.session.userId)) !== false
    const ragCount = await rag.count()
    const ragPipelineStatus = await ragPipeline.status()
    const isProd = process.env.NODE_ENV === 'production'

    res.json({
      configured,
      model: llm.modelLabel(),
      provider: providerLabel(configured),
      endpoint: configured
        ? isProd
          ? 'configured'
          : String(process.env.LLM_API_URL).replace(/\/$/, '')
        : null,
      modelId: process.env.LLM_MODEL || null,
      healthy: configured, // real probe deferred — configured endpoint assumed reachable
      ragEnabled,
      ragCount,
      embeddings: ragCount,
      ragPipeline: ragPipelineStatus,
    })
  } catch (e) { next(e) }
})

module.exports = router
