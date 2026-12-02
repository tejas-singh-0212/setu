// Run with: node --test server/test  (Node >= 18, no extra dependencies)
const test = require('node:test')
const assert = require('node:assert/strict')
const {
  buildDiagnosisPrompt,
  GROUNDED_SYSTEM_PROMPT,
  RULES_ONLY_SYSTEM_PROMPT,
} = require('../src/services/diagnosisPrompt')

const incident = {
  title: 'Schema drift detected on REST Countries API',
  type: 'drift',
  probable_cause: 'capital renamed to capital_city',
}
const rule = { summary: 'Upstream API schema change — contract mismatch.' }

test('no RAG hits → rules-only prompt, never claims history', () => {
  const { system, user } = buildDiagnosisPrompt(incident, rule, [])
  assert.equal(system, RULES_ONLY_SYSTEM_PROMPT)
  assert.match(system, /No similar past incidents were retrieved/)
  assert.doesNotMatch(system, /Ground your diagnosis/)
  assert.match(user, /Similar past incidents \(RAG\):\n- \(no similar incidents\)/)
})

test('RAG hits → grounded prompt with the rules baseline and every hit', () => {
  const hits = [{ content: 'fix A' }, { content: 'fix B' }]
  const { system, user } = buildDiagnosisPrompt(incident, rule, hits)
  assert.equal(system, GROUNDED_SYSTEM_PROMPT)
  assert.match(system, /Do not invent historical incidents/)
  assert.match(user, /Rules baseline: Upstream API schema change/)
  assert.match(user, /- fix A/)
  assert.match(user, /- fix B/)
})

test('both prompts keep the two-sentence contract', () => {
  for (const system of [GROUNDED_SYSTEM_PROMPT, RULES_ONLY_SYSTEM_PROMPT]) {
    assert.match(system, /exactly two sentences/)
    assert.match(system, /No preamble/)
  }
})

test('tolerates a missing probable_cause and non-array ragHits', () => {
  const { user } = buildDiagnosisPrompt({ title: 't', type: 'latency' }, rule, null)
  assert.match(user, /Signals: n\/a/)
})
