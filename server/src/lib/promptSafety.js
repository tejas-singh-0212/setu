// Prompt-safety helpers shared by the two LLM prompts (diagnosis, remedies).
//
// Everything that goes into a prompt is untrusted: incident titles and signals
// are derived from upstream responses, monitor names and URLs come from users.
// These helpers keep a prompt small (fewer tokens, less noise for the model)
// and make sure nothing sensitive or instruction-like survives into it.

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

// clean(value, max) → single-line plain text of at most `max` characters.
// Non-strings become ''. Long text is cut on a word boundary so a clipped
// sentence still reads as one.
function clean(value, max = 200) {
  if (typeof value !== 'string') return ''
  const text = value.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim()
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trim()
}

// untrusted(value, max) → clean() plus angle brackets replaced, so data can
// never close the <incident> block it is wrapped in or open a tag of its own.
function untrusted(value, max = 200) {
  return clean(value, max).replace(/</g, '‹').replace(/>/g, '›')
}

// safeUrl(url) → "https://host/path" with the query string, fragment and any
// userinfo removed. Monitor URLs often carry API keys in the query string;
// those must never reach the model. Anything that is not http(s) → ''.
function safeUrl(url) {
  if (typeof url !== 'string' || !url) return ''
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return `${u.protocol}//${u.host}${u.pathname}`.slice(0, 200)
  } catch {
    return ''
  }
}

// safeFields(schemaJson, maxFields) → compact { field: type } map for a stored
// contract. A name list (array) becomes type "any". Count, names and types are
// capped so one pathological response cannot blow up the prompt.
function safeFields(schemaJson, maxFields = 25) {
  const fields = schemaJson?.fields
  const out = {}
  if (Array.isArray(fields)) {
    for (const name of fields.slice(0, maxFields)) {
      const key = clean(String(name), 60)
      if (key) out[key] = 'any'
    }
  } else if (fields && typeof fields === 'object') {
    for (const [name, type] of Object.entries(fields).slice(0, maxFields)) {
      const key = clean(String(name), 60)
      if (key) out[key] = clean(String(type ?? 'any'), 30) || 'any'
    }
  }
  return out
}

module.exports = { clean, untrusted, safeUrl, safeFields }
