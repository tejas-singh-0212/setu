// Pure prompt construction for the diagnosis narrative (Part 2).
//
// Kept separate from services/diagnosis.js so the prompt contract introduced in
// the RAG-flow PR (retrieval-grounded vs. rules-only, no fabricated history) is
// unit-testable without a database, an LLM key or a RAG service.

const GROUNDED_SYSTEM_PROMPT =
  'You are an SRE assistant. Ground your diagnosis in the retrieved "Similar past incidents (RAG)" context together with the rules baseline and incident signals. Answer with exactly two sentences: (1) the probable root cause citing relevant RAG context where applicable, and (2) one concrete next action. Do not invent historical incidents or fixes not present in the supplied RAG context. No preamble.';

const RULES_ONLY_SYSTEM_PROMPT =
  "You are an SRE assistant. No similar past incidents were retrieved from RAG, so base your answer strictly on the rules baseline and incident signals without fabricating past fixes. Answer with exactly two sentences: (1) a probable root cause and (2) one concrete next action. No preamble.";

// buildDiagnosisPrompt(incident, rule, ragHits) → { system, user }
function buildDiagnosisPrompt(incident, rule, ragHits) {
  const hits = Array.isArray(ragHits) ? ragHits : [];
  const context =
    hits.map((h) => `- ${h.content}`).join("\n") || "- (no similar incidents)";
  return {
    system: hits.length ? GROUNDED_SYSTEM_PROMPT : RULES_ONLY_SYSTEM_PROMPT,
    user:
      `Incident: ${incident.title}\n` +
      `Type: ${incident.type}\n` +
      `Rules baseline: ${rule.summary}\n` +
      `Signals: ${incident.probable_cause || "n/a"}\n` +
      `Similar past incidents (RAG):\n${context}`,
  };
}

module.exports = {
  buildDiagnosisPrompt,
  GROUNDED_SYSTEM_PROMPT,
  RULES_ONLY_SYSTEM_PROMPT,
};
