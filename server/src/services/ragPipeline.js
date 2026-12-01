// RAG pipeline client — server-side HTTP wrapper for the FastAPI service in
// ./rag_pipeline (Chroma + Groq schema-fix suggestions).
//
// Contract (rag_pipeline/api.py):
//   GET  /health                                → { status, indexed_fixes }
//   POST /internal/v1/schema-fix-suggestions    → suggestion (X-User-Id header)
//   POST /internal/v1/fixes                     → index verified fix
//
// Everything degrades gracefully: if the pipeline is down or slow, callers
// get null and fall back to the built-in behaviour, so the demo never dies.

const crypto = require('crypto')

const BASE = () => (process.env.RAG_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '')

function internalHeaders(userId) {
  return {
    'Content-Type': 'application/json',
    'X-User-Id': String(userId),
    'X-Request-Id': crypto.randomUUID(),
    // Shared secret proving the call comes from this backend (see rag_pipeline/api.py)
    ...(process.env.RAG_SERVICE_TOKEN ? { 'X-Internal-Token': process.env.RAG_SERVICE_TOKEN } : {}),
  }
}

function allowSyntheticFixtures() {
  return process.env.NODE_ENV !== 'production' && process.env.RAG_ALLOW_SYNTHETIC_FIXTURES === 'true'
}

// change: { changeId, provider, changeType, diffSummary, expectedSchema, observedSchema }
// changeType uses the pipeline's vocabulary (field_renamed | type_changed |
// field_moved_or_nested) — callers map from ChangeEvent.change_type.
// Returns the parsed suggestion, or null on any failure.
async function suggestFix(change, userId, timeoutMs = 10000) {
  if (!userId) return null
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const res = await fetch(`${BASE()}/internal/v1/schema-fix-suggestions`, {
      method: 'POST',
      headers: internalHeaders(userId),
      body: JSON.stringify({
        change_id: String(change.changeId),
        provider: change.provider ? String(change.provider).slice(0, 200) : null,
        change_type: String(change.changeType),
        diff_summary: String(change.diffSummary || '').slice(0, 2000),
        expected_schema: change.expectedSchema || {},
        observed_schema: change.observedSchema || {},
        allow_synthetic_fixtures: allowSyntheticFixtures(),
      }),
      signal: controller.signal,
    })
    clearTimeout(timer)
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

// Index a verified drift fix into the RAG pipeline (non-fatal on failure).
async function indexFix(fix, userId, timeoutMs = 4000) {
  if (!userId || !fix || !Array.isArray(fix.mappings) || !fix.mappings.length) return null
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const res = await fetch(`${BASE()}/internal/v1/fixes`, {
      method: 'POST',
      headers: internalHeaders(userId),
      body: JSON.stringify({
        fix_id: String(fix.fixId),
        provider: String(fix.provider || 'unknown').slice(0, 200),
        change_type: String(fix.changeType || 'field_renamed'),
        diff_summary: String(fix.diffSummary || '').slice(0, 2000),
        expected_schema: fix.expectedSchema || {},
        observed_schema: fix.observedSchema || {},
        mappings: fix.mappings,
      }),
      signal: controller.signal,
    })
    clearTimeout(timer)
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  }
}

// → { available: boolean, indexedFixes: number|null, llmConfigured: boolean|null, model: string|null, url?: string }
async function status(timeoutMs = 2500) {
  const isProd = process.env.NODE_ENV === 'production'
  const baseInfo = isProd ? {} : { url: BASE() }
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const res = await fetch(`${BASE()}/health`, { signal: controller.signal })
    clearTimeout(timer)
    if (!res.ok) return { available: false, indexedFixes: null, llmConfigured: null, model: null, ...baseInfo }
    const health = await res.json()
    return {
      available: health.status === 'ok',
      indexedFixes: typeof health.indexed_fixes === 'number' ? health.indexed_fixes : null,
      llmConfigured: typeof health.llm_configured === 'boolean' ? health.llm_configured : null,
      model: typeof health.model === 'string' ? health.model : null,
      ...baseInfo,
    }
  } catch {
    return { available: false, indexedFixes: null, llmConfigured: null, model: null, ...baseInfo }
  }
}

module.exports = { suggestFix, indexFix, status }
