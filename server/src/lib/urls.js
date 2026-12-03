// Origin helpers.
//
// An origin never ends in a slash, but the environment variables that hold one
// are routinely pasted with one. `${origin}/api/auth/google/callback` then
// becomes `//api/auth/google/callback`: the OAuth provider rejects it as a
// redirect_uri mismatch, and a CORS comparison against the request's Origin
// header never matches.
function normalizeOrigin(value, fallback) {
  const origin = String(value || '').trim().replace(/\/+$/, '')
  return origin || fallback
}

module.exports = { normalizeOrigin }
