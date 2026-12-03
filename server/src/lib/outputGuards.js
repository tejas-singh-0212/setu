// Output guards for model-generated text.
//
// Two things must never reach a user:
//   1. advice that weakens security (turn off TLS checks, hardcode secrets,
//      bypass authentication, ignore errors);
//   2. any sentence implying Setu applied, verified or rolled back something
//      (context.md §9 R1 — Setu has no write access to the upstream).
//
// The patterns are small and high-precision on purpose. A match that is clearly
// negated is allowed, otherwise legitimate warnings would be rejected for
// containing the forbidden words. The negation may sit before the phrase
// ("never disable TLS verification") or right after it ("disabling TLS
// verification is not recommended").
//
// Every security rule also accepts the gerund and the imperative form
// ("Disabling TLS verification…", "Turn off certificate validation…"), and the
// applied-* rules accept an adverb ("has already been rolled out").

const NEGATION_BEFORE =
  /\b(?:never|not|no|nothing|don'?t|dont|can'?t|cannot|cant|hasn'?t|haven'?t|wasn'?t|weren'?t|avoid|avoiding|without|instead of|rather than)\b[^.!?]{0,24}$/i

// Only a predicate that negates the matched phrase itself: "is not
// recommended", "should be avoided", "is unsafe". "Disable TLS; do not wait"
// must still be caught, so nothing but a copula may come first.
const NEGATION_AFTER =
  /^\s*(?:(?:is|are|was|were|should|must|would|will|can|could|may)\s+(?:be\s+)?)?(?:not|never|avoided|rejected|discouraged|forbidden|unnecessary|unsafe|risky)\b/i

const TLS_NOUN = '(?:tls|ssl|cert(?:ificate)?)\\s+(?:check|checks|verification|verifications|validation|validations)'
// "hardcode the key" is advice to embed a credential; a bare "key" is fine
// everywhere else, so the in-code rule keeps the narrower noun list.
const CREDENTIALS = '(?:api\\s*)?(?:keys?|tokens?|passwords?|secrets?|credentials?)'
const SECRET_NOUNS = '(?:api\\s*keys?|tokens?|passwords?|secrets?|credentials?)'
const CODE_PLACE = '(?:source|code|repo|repository|git|config file)'
const APPLIED = '(?:applied|verified|rolled\\s+back|rolled\\s+out|deployed|executed|shipped|merged|reverted|restored)'

const RULES = [
  {
    id: 'tls',
    re: new RegExp(
      `\\b(?:disables|disabling|disable|turns\\s+off|turning\\s+off|turn\\s+off|skips|skipping|skip|bypasses|bypassing|bypass)\\s+(?:the\\s+|all\\s+|any\\s+)?${TLS_NOUN}\\b`,
      'i'
    ),
    label: 'advises disabling TLS checks',
  },
  {
    id: 'tls-flag',
    re: /(?:NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*0|rejectUnauthorized\s*:\s*false|InsecureSkipVerify\s*:\s*true|verify\s*=\s*false)/i,
    label: 'advises turning off certificate validation',
  },
  {
    id: 'hardcode',
    re: new RegExp(
      `\\bhard\\s?-?cod(?:e|ed|ing)\\s+(?:the\\s+|an?\\s+|your\\s+)?${CREDENTIALS}\\b`,
      'i'
    ),
    label: 'advises hardcoding credentials',
  },
  {
    id: 'secrets-in-code',
    re: new RegExp(
      `\\b${SECRET_NOUNS}\\s+(?:in|into)\\s+(?:the\\s+)?${CODE_PLACE}\\b` +
        `|\\b(?:commit|commits|committing|check\\s+in|checking\\s+in)\\s+(?:the\\s+|an?\\s+|your\\s+)?${SECRET_NOUNS}\\s+(?:to|into)\\s+(?:the\\s+)?${CODE_PLACE}\\b`,
      'i'
    ),
    label: 'advises storing credentials in code',
  },
  {
    id: 'skip-auth',
    re: /\b(?:skips|skipping|skip|bypasses|bypassing|bypass|disables|disabling|disable|turns\s+off|turning\s+off|turn\s+off)\s+(?:the\s+|all\s+|any\s+)?(?:auth|authentication|authorization|authorisation)\b/i,
    label: 'advises bypassing authentication',
  },
  {
    id: 'ignore-errors',
    re: /\b(?:ignores|ignoring|ignore|swallows|swallowing|swallow|silences|silencing|silence)\s+(?:the\s+|all\s+|any\s+)?(?:errors?|exceptions?|warnings?|failures?)\b/i,
    label: 'advises ignoring errors',
  },
  {
    id: 'applied-active',
    re: new RegExp(
      `\\b(?:i|we|setu)\\s+(?:have\\s+|has\\s+|had\\s+)?(?:already\\s+|now\\s+|just\\s+)?(?:${APPLIED}|fixed)\\b`,
      'i'
    ),
    label: 'claims a fix was applied',
  },
  {
    id: 'applied-passive',
    re: new RegExp(
      `\\b(?:fix|fixes|remedy|remedies|remediation|change|changes|patch|patches|contract|schema|mapping|mappings|update|updates|rollback|rollbacks)\\s+(?:has|have|had|was|were)\\s+(?:already\\s+|now\\s+|just\\s+)?(?:been\\s+)?${APPLIED}\\b`,
      'i'
    ),
    label: 'claims a fix was applied',
  },
]

// findViolation(text) → { id, label } for the first rule that fires, else null.
function findViolation(text) {
  if (typeof text !== 'string' || !text) return null
  for (const rule of RULES) {
    const m = rule.re.exec(text)
    if (!m) continue
    const before = text.slice(Math.max(0, m.index - 40), m.index)
    if (NEGATION_BEFORE.test(before)) continue
    const end = m.index + m[0].length
    if (NEGATION_AFTER.test(text.slice(end, end + 40))) continue
    return { id: rule.id, label: rule.label }
  }
  return null
}

module.exports = { findViolation, RULES }
