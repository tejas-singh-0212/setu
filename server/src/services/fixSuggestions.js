// Fix-suggestion service.
//
// Setu monitors APIs it does not own: it can see the response contract but it
// cannot read or modify the upstream codebase. So the product never claims to
// apply a fix. This service is the whole of that story:
//
//   suggest(incident) → one LLM call → store the suggestion on the incident
//
// What it deliberately does NOT do: write to the monitor, touch schema
// versions, run a post-check, or roll anything back. There is no approval
// step because there is nothing to approve — the output is advice for the
// team that owns the upstream.
//
// Storage: Incident.suggestion (jsonb) — survives restarts, one per incident,
// regenerated only when the caller asks for it explicitly.

const { query } = require('../lib/db')
const { toIso } = require('../lib/time')
const llm = require('./llm')

// Kept small and explicit: the model is told exactly what it may propose.
const KINDS = ['field_mapping', 'schema_update', 'retry', 'timeout', 'cache', 'interval', 'manual']

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const SYSTEM_PROMPT = `You are an SRE assistant reviewing a production API incident for a team that owns the upstream service but whose code you cannot see.

You are given the incident, and for schema drift the expected vs observed response contract.

Produce ONE tentative fix. You may only propose these kinds:
- "field_mapping"  – rename/remap fields so the client contract matches the response (include source and target paths)
- "schema_update"  – update the published contract/version if the upstream change is intended
- "retry"          – retry with backoff for transient failures
- "timeout"        – raise the client timeout
- "cache"          – cache idempotent responses
- "interval"       – adjust polling cadence
- "manual"         – investigate by hand

Rules:
- You cannot see or change their code. Frame the fix as advice for the owning team.
- Never claim the fix has been applied, verified, or rolled back.
- Be concrete: name the field paths, the numbers, the endpoint.
- If the evidence is too thin to propose anything, use kind "manual" and say what to inspect.

Reply with JSON only:
{"kind":"<one of the kinds>","title":"<=80 chars","summary":"1-2 sentences on the fix","detail":{"steps":["..."],"mappings":[{"source_path":"$.a","target_path":"$.b","operation":"rename"}]},"confidence":0.0-1.0}`

// Build the prompt payload from what we actually store on the incident.
function buildPrompt(incident, drift) {
  const parts = [
    `Incident: ${incident.title}`,
    `Type: ${incident.type}`,
    `Severity: ${incident.severity || 'unknown'}`,
    `Monitor: ${incident.monitor_name || incident.monitorName || 'unknown'}`,
    `Endpoint: ${incident.monitor_url || incident.monitorUrl || 'unknown'}`,
    `Signals: ${incident.probable_cause || incident.probableCause || 'n/a'}`,
  ]
  if (incident.diagnosis?.summary) parts.push(`Diagnosis: ${incident.diagnosis.summary}`)
  if (drift?.change) {
    parts.push(`Detected change: ${drift.change.changeType}`)
    if (drift.expected?.schema_json) {
      parts.push(`Expected contract:\n${JSON.stringify(drift.expected.schema_json)}`)
    }
    if (drift.detected?.schema_json) {
      parts.push(`Observed contract:\n${JSON.stringify(drift.detected.schema_json)}`)
    }
  }
  return parts.join('\n')
}

// Tolerant parse: models wrap JSON in prose or fences often enough to matter.
function parseSuggestion(text) {
  if (!text || typeof text !== 'string') return null
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const body = (fenced ? fenced[1] : text).trim()
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start === -1 || end === -1 || end < start) return null
  let raw
  try {
    raw = JSON.parse(body.slice(start, end + 1))
  } catch {
    return null
  }
  const kind = KINDS.includes(raw.kind) ? raw.kind : 'manual'
  const title = String(raw.title || '').trim().slice(0, 120) || 'Investigate the upstream change'
  const summary = String(raw.summary || '').trim().slice(0, 1200)
  const steps = Array.isArray(raw.detail?.steps)
    ? raw.detail.steps.filter((s) => typeof s === 'string' && s.trim()).slice(0, 10).map((s) => s.trim().slice(0, 400))
    : []
  const mappings = Array.isArray(raw.detail?.mappings)
    ? raw.detail.mappings
        .filter((m) => m && typeof m.source_path === 'string' && typeof m.target_path === 'string')
        .slice(0, 20)
        .map((m) => ({
          source_path: m.source_path.slice(0, 300),
          target_path: m.target_path.slice(0, 300),
          operation: String(m.operation || 'rename').slice(0, 40),
        }))
    : []
  const confidence = Number(raw.confidence)
  return {
    kind,
    title,
    summary,
    detail: { steps, mappings },
    confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : null,
  }
}

// Rules-only fallback: keeps the product useful with no LLM configured.
// `drift` (expected/observed contracts) sharpens the drift case — it is what the
// LLM prompt gets too, so the rules path should not be blinder than the model.
function diffFields(drift) {
  const fieldsOf = (v) => {
    const f = v?.schema_json?.fields
    if (Array.isArray(f)) return Object.fromEntries(f.map((n) => [n, 'any']))
    return f && typeof f === 'object' ? f : {}
  }
  const exp = fieldsOf(drift?.expected)
  const det = fieldsOf(drift?.detected)
  const removed = Object.keys(exp).filter((k) => !(k in det))
  const added = Object.keys(det).filter((k) => !(k in exp))
  const retyped = Object.keys(exp).filter((k) => k in det && exp[k] !== det[k])
  return { removed, added, retyped }
}

function fallbackSuggestion(incident, drift) {
  const byType = {
    drift: {
      kind: 'schema_update',
      title: 'Review the changed response contract',
      summary:
        'The upstream response no longer matches the expected contract. Decide whether the change is intended: if so publish the new contract, otherwise restore the removed/renamed fields.',
      detail: {
        steps: [
          'Compare the expected and observed contracts on this incident.',
          'Confirm with the owning team whether the change is intentional.',
          'If intentional, publish the new contract so downstream consumers can migrate.',
          'If not, restore the removed or renamed fields upstream.',
        ],
        mappings: [],
      },
    },
    latency: {
      kind: 'retry',
      title: 'Add retry with backoff on the slow path',
      summary:
        'Repeated calls exceeded the latency threshold. Retry transient failures with exponential backoff and check whether the payload or query grew.',
      detail: {
        steps: [
          'Check the slow call timings on the Telemetry page.',
          'Retry idempotent requests with exponential backoff.',
          'If the payload grew, investigate pagination or projection upstream.',
        ],
        mappings: [],
      },
    },
    error: {
      kind: 'manual',
      title: 'Reproduce the 5xx burst',
      summary:
        'The endpoint returned a burst of server errors. Inspect upstream logs for the affected window and confirm whether the errors are still occurring.',
      detail: { steps: ['Correlate the error window with upstream deploys or config changes.', 'Reproduce against a staging endpoint.'], mappings: [] },
    },
    dependency: {
      kind: 'manual',
      title: 'Resolve the dependency warning',
      summary:
        'A certificate or DNS dependency is at risk. Renew or revalidate it before it expires.',
      detail: { steps: ['Check certificate expiry for the host.', 'Renew or reissue before expiry.'], mappings: [] },
    },
  }
  const base = byType[incident.type] || byType.error
  if (incident.type === 'drift' && drift) {
    const { removed, added, retyped } = diffFields(drift)
    const steps = []
    if (removed.length && added.length) {
      // Same-count rename is the common case (capital → capital_city). Flag the
      // rest for review rather than guessing pairwise.
      steps.push(`${removed.join(', ')} disappeared while ${added.join(', ')} appeared — treat as a rename if the meaning matches.`)
    } else if (removed.length) {
      steps.push(`Restore the removed field${removed.length > 1 ? 's' : ''}: ${removed.join(', ')}.`)
    } else if (added.length) {
      steps.push(`Decide whether to publish the new field${added.length > 1 ? 's' : ''}: ${added.join(', ')}.`)
    }
    if (retyped.length) steps.push(`Fix the type change on: ${retyped.join(', ')} — parsing downstream must follow the new type.`)
    steps.push('Publish a new contract version so downstream consumers can migrate.')

    // Only make a mapping claim when the pairing is unambiguous.
    const mappings =
      removed.length === 1 && added.length === 1
        ? [{ source_path: `$.${added[0]}`, target_path: `$.${removed[0]}`, operation: 'rename' }]
        : []
    return {
      ...base,
      detail: { steps, mappings },
      confidence: null,
    }
  }
  return { ...base, confidence: null }
}

// suggest(incidentId, userId, { force }) → stored suggestion
// - returns the stored suggestion when present (no repeated LLM spend)
// - `force` regenerates
// - ownership is enforced by the caller (routes/incidents.js)
async function suggest(incidentId, userId, { force = false } = {}) {
  const { rows } = await query(
    `SELECT i.*, m.name AS monitor_name, m.url AS monitor_url
     FROM incident i JOIN monitor m ON m.id = i.monitor_id
     WHERE i.id = $1 AND m.user_id = $2`,
    [incidentId, userId]
  )
  if (!rows.length) {
    const e = new Error('Incident not found')
    e.status = 404
    throw e
  }
  const incident = rows[0]

  if (incident.suggestion && !force) return toDto(incident.suggestion, `GET /api/incidents/${incidentId}`)

  // Drift context — both contracts, so the model can name real fields.
  // Use the change this incident was opened for; a monitor can have several
  // drift incidents over time, and "the latest change" may not be this one.
  let drift = null
  if (incident.type === 'drift') {
    const linked = await query(
      `SELECT payload FROM incidentevent
       WHERE incident_id = $1 AND kind = 'detected' AND payload ? 'changeId'
       ORDER BY at DESC LIMIT 1`,
      [incidentId]
    )
    const changeId = linked.rows[0]?.payload?.changeId
    const ce = await query(
      `SELECT ce.change_type,
              old_v.schema_json AS expected_schema,
              new_v.schema_json AS observed_schema,
              old_v.version AS expected_version
       FROM changeevent ce
       JOIN schemaversion old_v ON old_v.id = ce.old_schema_id
       JOIN schemaversion new_v ON new_v.id = ce.new_schema_id
       WHERE ce.monitor_id = $1
         AND ($2::uuid IS NULL OR ce.id = $2::uuid)
       ORDER BY ce.detected_at DESC LIMIT 1`,
      [incident.monitor_id, typeof changeId === 'string' && UUID.test(changeId) ? changeId : null]
    )
    if (ce.rows[0]) {
      const r = ce.rows[0]
      drift = {
        change: { changeType: r.change_type },
        expected: { schema_json: r.expected_schema, version: r.expected_version },
        detected: { schema_json: r.observed_schema },
      }
    }
  }

  // ---- Integration seam for the RAG pipeline (deliberately not wired yet) ----
  // When the RAG service grows a "suggest a fix" endpoint, it returns the same
  // shape this module stores: { kind, title, summary, detail:{steps,mappings},
  // confidence }. Fill in the call below and set source = 'rag' on success.
  // Nothing else in the product changes: the column, the DTO and the UI already
  // read whatever lands in Incident.suggestion.
  let payload
  let source = 'rules'
  if (llm.isConfigured()) {
    try {
      const text = await llm.chat(SYSTEM_PROMPT, buildPrompt(incident, drift))
      const parsed = text ? parseSuggestion(text) : null
      if (parsed) {
        payload = parsed
        source = 'llm'
      }
    } catch (e) {
      console.error('Suggestion LLM call failed, using rules:', e.message)
    }
  }
  if (!payload) payload = fallbackSuggestion(incident, drift)

  const suggestion = {
    ...payload,
    source,
    model: source === 'llm' ? llm.modelLabel() : null,
    generatedAt: new Date().toISOString(),
    // Explicit contract for the UI and for anything reading this later.
    appliesChanges: false,
  }

  await query(`UPDATE incident SET suggestion = $2::jsonb WHERE id = $1`, [incidentId, JSON.stringify(suggestion)])
  await query(
    `INSERT INTO incidentevent (incident_id, kind, actor, payload)
     VALUES ($1, 'suggested', $2, $3::jsonb)`,
    [incidentId, source === 'llm' ? 'llm' : 'system', JSON.stringify({ kind: suggestion.kind, source })]
  )
  return toDto(suggestion, `GET /api/incidents/${incidentId}`)
}

function toDto(s, links) {
  return {
    kind: s.kind,
    title: s.title,
    summary: s.summary,
    detail: s.detail || { steps: [], mappings: [] },
    confidence: s.confidence ?? null,
    source: s.source || 'rules',
    model: s.model || null,
    generatedAt: toIso(s.generatedAt),
    appliesChanges: false,
    // Where the fix has to happen: the team that owns the upstream, not Setu.
    action: 'none',
    note: 'Suggested only — Setu cannot read or modify the upstream codebase.',
    links: links || null,
  }
}

module.exports = { suggest, toDto, parseSuggestion, fallbackSuggestion, KINDS }
