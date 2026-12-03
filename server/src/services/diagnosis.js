// Diagnosis service — rules first, then a short LLM narrative.
// diagnose(incident) stores Incident.diagnosis {summary, confidence, llm, rules}
// and an IncidentEvent(diagnosis). LLM failure → rules-only, never a 5xx.

const { query } = require('../lib/db')
const llm = require('./llm')
const { buildDiagnosisPrompt } = require('./diagnosisPrompt')
const { clean } = require('../lib/promptSafety')
const { findViolation } = require('../lib/outputGuards')

const RULES = {
  drift: {
    summary: 'Upstream API schema change — the response contract no longer matches the expected schema.',
    confidence: 0.92,
  },
  latency: {
    summary: 'Third-party slowness or payload growth — repeated calls exceeded the latency threshold.',
    confidence: 0.85,
  },
  error: {
    summary: 'Upstream 5xx burst — the target returned server errors in a short window.',
    confidence: 0.88,
  },
  dependency: {
    summary: 'Dependency health issue — certificate expiry or DNS/upstream failure.',
    confidence: 0.9,
  },
}

const MAX_SUMMARY = 600

// Diagnoses started and not finished yet. The first diagnosis now runs in the
// background (routes/incidents.js), so the same incident can be opened twice
// at once — two tabs, or a reload. Without this guard that would spend two
// LLM calls and write two diagnosis events.
const inProgress = new Set()

async function diagnose(incident) {
  // Already diagnosed?
  if (incident.diagnosis && incident.diagnosis.summary) return incident.diagnosis
  if (inProgress.has(incident.id)) return null
  inProgress.add(incident.id)
  try {
    return await runDiagnosis(incident)
  } finally {
    inProgress.delete(incident.id)
  }
}

async function runDiagnosis(incident) {
  const rule = RULES[incident.type] || RULES.error
  const rules = {
    type: incident.type,
    probableCause: incident.probable_cause,
    rule: rule.summary,
  }

  // Move to diagnosing while we work (a resolved incident stays resolved)
  if (incident.status === 'open') {
    await query(`UPDATE incident SET status = 'diagnosing' WHERE id = $1 AND status = 'open'`, [incident.id])
  }

  let summary = rule.summary
  const confidence = rule.confidence
  let llmUsed = false

  // LLM narrative (augment only — rules always produce a usable diagnosis)
  if (llm.isConfigured()) {
    try {
      const { system, user } = buildDiagnosisPrompt(incident, rule)
      // 1,000 is a ceiling, not a target: the reply is two sentences, but a
      // reasoning model spends part of the budget thinking before it writes.
      const text = await llm.chat(system, user, { maxTokens: 1000 })
      const narrative = clean(text, MAX_SUMMARY)
      // Two sentences of plain text, and nothing that claims Setu acted.
      const violation = narrative ? findViolation(narrative) : null
      if (narrative && !violation) {
        summary = narrative
        llmUsed = true
      } else if (violation) {
        console.error(`Diagnosis narrative rejected (${violation.label}); using rules.`)
      }
    } catch (e) {
      console.error('Diagnosis LLM call failed (continuing rules-only):', e.message)
    }
  }

  const diagnosis = {
    summary,
    confidence: Math.round(confidence * 100) / 100,
    llm: llmUsed,
    rules,
  }

  await query(`UPDATE incident SET diagnosis = $2::jsonb WHERE id = $1`, [incident.id, JSON.stringify(diagnosis)])
  await query(
    `INSERT INTO incidentevent (incident_id, kind, actor, payload)
     VALUES ($1, 'diagnosis', $2, $3::jsonb)`,
    [incident.id, llmUsed ? 'llm' : 'rules', JSON.stringify({ confidence: diagnosis.confidence, llm: llmUsed })]
  )

  return diagnosis
}

module.exports = { diagnose }
