// Unit tests for the suggested-fix service. No database, no LLM: these cover the
// two things that can silently corrupt the stored suggestion — the model's
// output parsing, and the rules fallback that runs when no LLM is configured.

const test = require('node:test')
const assert = require('node:assert')

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://unused'

const svc = require('../src/services/fixSuggestions')

const KINDS = svc.KINDS

test('parses a clean JSON suggestion', () => {
  const out = svc.parseSuggestion(
    '{"kind":"field_mapping","title":"Map capital","summary":"Rename it.","detail":{"steps":["a"],"mappings":[{"source_path":"$.capital_city","target_path":"$.capital","operation":"rename"}]},"confidence":0.8}'
  )
  assert.equal(out.kind, 'field_mapping')
  assert.equal(out.title, 'Map capital')
  assert.deepEqual(out.detail.steps, ['a'])
  assert.equal(out.detail.mappings[0].source_path, '$.capital_city')
  assert.equal(out.confidence, 0.8)
})

test('unwraps a fenced code block and surrounding prose', () => {
  const out = svc.parseSuggestion(
    'Sure, here it is:\n```json\n{"kind":"retry","title":"Retry","summary":"s","detail":{}}\n```\nHope that helps.'
  )
  assert.equal(out.kind, 'retry')
  assert.equal(out.title, 'Retry')
})

test('clamps confidence into 0..1 and nulls non-numbers', () => {
  assert.equal(svc.parseSuggestion('{"kind":"retry","title":"t","summary":"s","confidence":1.7}').confidence, 1)
  assert.equal(svc.parseSuggestion('{"kind":"retry","title":"t","summary":"s","confidence":-3}').confidence, 0)
  assert.equal(svc.parseSuggestion('{"kind":"retry","title":"t","summary":"s","confidence":"high"}').confidence, null)
})

test('rejects non-JSON output instead of inventing a suggestion', () => {
  assert.equal(svc.parseSuggestion('I could not determine a fix.'), null)
  assert.equal(svc.parseSuggestion(''), null)
  assert.equal(svc.parseSuggestion(null), null)
  assert.equal(svc.parseSuggestion('{"kind":'), null)
})

test('unknown kind → manual; missing title gets a safe default', () => {
  const out = svc.parseSuggestion('{"kind":"rm -rf","title":"","summary":"  ","detail":{}}')
  assert.equal(out.kind, 'manual')
  assert.ok(out.title.length > 0)
  assert.equal(out.summary, '')
})

test('drops malformed mappings and caps their count', () => {
  const many = Array.from({ length: 50 }, (_, i) => ({ source_path: `$.a${i}`, target_path: `$.b${i}` }))
  const out = svc.parseSuggestion(
    JSON.stringify({ kind: 'field_mapping', title: 't', summary: 's', detail: { mappings: [...many, { nope: 1 }, null] } })
  )
  assert.equal(out.detail.mappings.length, 20)
  assert.ok(out.detail.mappings.every((m) => m.source_path && m.target_path && m.operation))
})

test('every parsed kind is on the allow-list', () => {
  for (const kind of ['field_mapping', 'schema_update', 'retry', 'timeout', 'cache', 'interval', 'manual', 'bogus']) {
    const out = svc.parseSuggestion(JSON.stringify({ kind, title: 't', summary: 's' }))
    assert.ok(KINDS.includes(out.kind), `${out.kind} not in allow-list`)
  }
})

test('rules fallback covers each incident type', () => {
  for (const type of ['drift', 'latency', 'error', 'dependency', 'unknown-type']) {
    const out = svc.fallbackSuggestion({ type })
    assert.ok(KINDS.includes(out.kind))
    assert.ok(out.title.length > 0)
    assert.ok(out.summary.length > 0)
    assert.equal(out.confidence, null)
  }
})

test('drift fallback names the real changed fields', () => {
  const drift = {
    expected: { schema_json: { fields: { capital: 'string', flag: 'string', name: 'string' } } },
    detected: { schema_json: { fields: { capital_city: 'string', name: 'string' } } },
  }
  const out = svc.fallbackSuggestion({ type: 'drift' }, drift)
  const text = out.detail.steps.join(' ')
  assert.match(text, /capital/)
  assert.match(text, /flag/)
  assert.match(text, /capital_city/)
})

test('drift fallback claims a rename only when the pairing is unambiguous', () => {
  const one = {
    expected: { schema_json: { fields: { capital: 'string' } } },
    detected: { schema_json: { fields: { capital_city: 'string' } } },
  }
  assert.equal(svc.fallbackSuggestion({ type: 'drift' }, one).detail.mappings.length, 1)

  const ambiguous = {
    expected: { schema_json: { fields: { capital: 'string', flag: 'string' } } },
    detected: { schema_json: { fields: { capital_city: 'string' } } },
  }
  assert.equal(svc.fallbackSuggestion({ type: 'drift' }, ambiguous).detail.mappings.length, 0)
})

test('the DTO tells every client that nothing is applied', () => {
  const dto = svc.toDto({ kind: 'retry', title: 't', summary: 's', detail: {}, confidence: 0.5 })
  assert.equal(dto.appliesChanges, false)
  assert.equal(dto.action, 'none')
  assert.match(dto.note, /cannot read or modify the upstream/)
})

test('a suggestion with no detail still produces a usable DTO', () => {
  const dto = svc.toDto({ kind: 'manual', title: 't', summary: 's' })
  assert.deepEqual(dto.detail, { steps: [], mappings: [] })
  assert.equal(dto.confidence, null)
  assert.equal(dto.source, 'rules')
})
