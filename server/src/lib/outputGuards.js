// Output guards for model-generated text.
//
// Two things must never reach a user:
//   1. advice that weakens security (turn off TLS checks, hardcode secrets,
//      bypass authentication, ignore errors);
//   2. any sentence implying Setu applied, verified or rolled back something
//      (context.md §9 R1 — Setu has no write access to the upstream).
//
// The patterns are small and high-precision on purpose. A match that is clearly
// negated ("never disable TLS verification") is allowed, otherwise legitimate
// warnings would be rejected for containing the forbidden words.

const NEGATION = /\b(never|not|no|nothing|don't|dont|avoid|without|instead of|rather than)\b[^.!?]{0,24}$/i

const RULES = [
  {
    id: 'tls',
    re: /disable\s+(?:the\s+)?(?:tls|ssl|cert(?:ificate)?)\s+(?:check|checks|verification|validation|validations)/i,
    label: 'advises disabling TLS checks',
  },
  {
    id: 'tls-flag',
    re: /(?:NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*0|rejectUnauthorized\s*:\s*false|InsecureSkipVerify\s*:\s*true|verify\s*=\s*false)/i,
    label: 'advises turning off certificate validation',
  },
  {
    id: 'hardcode',
    re: /hard\s?-?cod(?:e|ing)\s+(?:the\s+)?(?:api\s*)?(?:key|keys|token|tokens|password|passwords|credential|credentials|secret|secrets)/i,
    label: 'advises hardcoding credentials',
  },
  {
    id: 'secrets-in-code',
    re: /(?:api\s*keys?|tokens?|passwords?|secrets?|credentials?)\s+(?:in|into)\s+(?:the\s+)?(?:source|code|repo|repository|git|config file)/i,
    label: 'advises storing credentials in code',
  },
  {
    id: 'skip-auth',
    re: /(?:skip|bypass|disable)\s+(?:the\s+)?(?:auth|authentication|authorization|authorisation)/i,
    label: 'advises bypassing authentication',
  },
  {
    id: 'ignore-errors',
    re: /ignore\s+(?:the\s+|all\s+)?(?:errors?|exceptions?|warnings?)/i,
    label: 'advises ignoring errors',
  },
  {
    id: 'applied-active',
    re: /\b(?:i|we|setu)\s+(?:have\s+|has\s+)?(?:applied|verified|rolled\s+back|deployed|executed|fixed)\b/i,
    label: 'claims a fix was applied',
  },
  {
    id: 'applied-passive',
    re: /\b(?:fix|fixes|remedy|remedies|change|changes|patch|contract|schema|mapping|mappings|update|updates)\s+(?:has|have|was|were)\s+(?:been\s+)?(?:applied|verified|rolled\s+back|deployed|executed)\b/i,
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
    if (NEGATION.test(before)) continue
    return { id: rule.id, label: rule.label }
  }
  return null
}

module.exports = { findViolation, RULES }
