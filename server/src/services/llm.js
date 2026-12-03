// Groq client — the only AI path in Setu.
//
// The backend calls Groq directly with GROQ_API_KEY from server/.env. The key
// never leaves the server: no route returns it and no prompt contains it.
//
// chat() never throws a raw error to callers: it raises LlmUnavailable (with a
// short `code`) so the caller can fall back to rules (context.md §9 R1/R2).

const { clean } = require('../lib/promptSafety')

class LlmUnavailable extends Error {
  constructor(message, code) {
    super(message || 'LLM unavailable')
    this.name = 'LlmUnavailable'
    this.status = 503
    // not_configured | timeout | rate_limited | http_error | bad_response | network_error
    this.code = code || 'unavailable'
  }
}

// Groq's production model on the free and developer tiers. Llama 3.3 70B
// (llama-3.3-70b-versatile) was shut down for those tiers on 16 Aug 2026 and
// is Enterprise-only; set GROQ_MODEL to use it with an enterprise key.
const DEFAULT_MODEL = 'openai/gpt-oss-120b'
const DEFAULT_API_URL = 'https://api.groq.com/openai/v1'
const TIMEOUT_MS = 15000

// Models that reason before answering (reasoning tokens count toward
// max_tokens) and that support strict, schema-constrained JSON output.
const REASONING = /gpt-oss/i
const STRICT_SCHEMA = /^(openai\/gpt-oss-(?:20b|120b)|qwen\/qwen3\.8-27b|meta-models\/muse-spark-open)$/i

function apiUrl() {
  return (process.env.GROQ_API_URL || DEFAULT_API_URL).replace(/\/+$/, '')
}

function modelId() {
  return (process.env.GROQ_MODEL || DEFAULT_MODEL).trim()
}

function isConfigured() {
  return Boolean((process.env.GROQ_API_KEY || '').trim())
}

// Human label for the UI. Never contains the key or the endpoint.
function modelLabel() {
  if (!isConfigured()) return null
  const id = modelId()
  if (/gpt-oss-120b/i.test(id)) return 'GPT-OSS 120B (Groq)'
  if (/gpt-oss-20b/i.test(id)) return 'GPT-OSS 20B (Groq)'
  if (/llama-3\.3-70b/i.test(id)) return 'Llama 3.3 70B (Groq)'
  return `${id} (Groq)`
}

function supportsStrictSchema() {
  return STRICT_SCHEMA.test(modelId())
}

// chat(system, user, opts) → assistant text. Throws LlmUnavailable on any failure.
//   opts.maxTokens   – ceiling for the reply (max_completion_tokens, which
//                      includes the reasoning tokens of reasoning models)
//   opts.temperature – sampling temperature
//   opts.schema      – { name, strict, schema } JSON Schema; the reply is then
//                      constrained to that shape (falls back to JSON mode on
//                      models without strict support)
async function chat(system, user, { maxTokens = 400, temperature = 0.2, schema = null } = {}) {
  const key = (process.env.GROQ_API_KEY || '').trim()
  if (!key) throw new LlmUnavailable('GROQ_API_KEY is not configured', 'not_configured')
  if (typeof system !== 'string' || typeof user !== 'string' || !system.trim() || !user.trim()) {
    throw new LlmUnavailable('chat() needs a system and a user message', 'bad_request')
  }

  const id = modelId()
  const body = {
    model: id,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    max_completion_tokens: maxTokens,
    temperature,
    // Keep reasoning short: it is billed and counts toward max_tokens.
    ...(REASONING.test(id) ? { reasoning_effort: 'low' } : {}),
  }

  const call = (responseFormat) => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    return fetch(`${apiUrl()}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify(responseFormat ? { ...body, response_format: responseFormat } : body),
      signal: controller.signal,
    }).finally(() => clearTimeout(timer))
  }

  try {
    let res
    if (schema && supportsStrictSchema()) {
      res = await call({ type: 'json_schema', json_schema: schema })
      // A model or plan that rejects the schema: same prompt, plain JSON mode.
      if (res.status === 400) res = await call({ type: 'json_object' })
    } else if (schema) {
      res = await call({ type: 'json_object' })
    } else {
      res = await call(null)
    }

    if (res.status === 429) throw new LlmUnavailable('Groq rate limit reached', 'rate_limited')
    if (!res.ok) {
      // Groq explains refusals in error.message ("model decommissioned", ...).
      // Keep a short excerpt for the server log — never the key, never the body.
      const detail = await res.json().catch(() => null)
      const reason = clean(detail?.error?.message, 160)
      throw new LlmUnavailable(`Groq HTTP ${res.status}${reason ? `: ${reason}` : ''}`, 'http_error')
    }
    const data = await res.json()
    const text = data?.choices?.[0]?.message?.content
    if (typeof text !== 'string' || !text.trim()) {
      throw new LlmUnavailable('Groq returned no content', 'bad_response')
    }
    return text
  } catch (e) {
    if (e.name === 'AbortError') throw new LlmUnavailable('Groq call timed out', 'timeout')
    if (e instanceof LlmUnavailable) throw e
    throw new LlmUnavailable(`Groq call failed: ${e.message}`, 'network_error')
  }
}

module.exports = {
  chat,
  isConfigured,
  modelId,
  modelLabel,
  supportsStrictSchema,
  LlmUnavailable,
  DEFAULT_MODEL,
  DEFAULT_API_URL,
  TIMEOUT_MS,
}
