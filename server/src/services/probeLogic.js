// Pure probe rules — no database, no network, no timers.
//
// Everything here is unit-testable, and both probes.js and probeScheduler.js
// import it, so the scheduler and the prober can never disagree about what an
// interval, a retry or a health-score change means.

// ---------- Scheduling ----------

const MIN_INTERVAL_SEC = 10 // below this a monitor would mostly be measuring itself
const MAX_INTERVAL_SEC = 24 * 60 * 60
const DEFAULT_INTERVAL_SEC = 60

// Any positive number of seconds is honoured (a 30s monitor really probes every
// 30s). Nonsense values fall back to the default instead of throwing.
function normalizeIntervalSec(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_INTERVAL_SEC
  return Math.min(MAX_INTERVAL_SEC, Math.max(MIN_INTERVAL_SEC, Math.round(n)))
}

// ---------- Retries ----------

const MAX_RETRIES = 5
const RETRY_BASE_MS = 300
const RETRY_MAX_MS = 3000

function clampRetries(value) {
  const n = Math.floor(Number(value))
  if (!Number.isFinite(n) || n < 0) return 0
  return Math.min(MAX_RETRIES, n)
}

// Exponential backoff before retry number `attempt` (1 = after the first failure).
function backoffMs(attempt) {
  const n = Math.max(1, Math.floor(Number(attempt) || 1))
  return Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (n - 1))
}

// Only failures that can plausibly clear on their own are retried: no response
// at all (DNS/TCP/TLS error, timeout) or a 5xx. A 4xx is the target's answer —
// repeating the request will not change it, and a 429 would only add load.
function isTransientFailure({ statusCode }) {
  return statusCode === 0 || statusCode >= 500
}

// ---------- Health score (0–100) ----------

const SLOW_MS = 1000
const RECOVERY_PER_CLEAN_PROBE = 1

// healthDelta({ ok, statusCode, latencyMs }) → signed change to the score.
// Penalties are unchanged from the original prober; the difference is that a
// clean probe now earns a point back, so a monitor that recovers stops looking
// degraded instead of staying penalised forever.
function healthDelta({ ok, statusCode = 0, latencyMs = 0 }) {
  let delta = 0
  if (!ok) delta -= 5
  if (statusCode >= 500) delta -= 10
  if (latencyMs > SLOW_MS) delta -= 3
  // Anything that cost points earns nothing back.
  if (delta === 0) delta = RECOVERY_PER_CLEAN_PROBE
  return delta
}

module.exports = {
  MIN_INTERVAL_SEC,
  MAX_INTERVAL_SEC,
  DEFAULT_INTERVAL_SEC,
  normalizeIntervalSec,
  MAX_RETRIES,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  clampRetries,
  backoffMs,
  isTransientFailure,
  SLOW_MS,
  RECOVERY_PER_CLEAN_PROBE,
  healthDelta,
}
