// Time helpers — the client half of the contract in server/src/lib/time.js.
//
// The API always sends RFC 3339 timestamps (with Z or an explicit offset).
// Never pass a bare 'YYYY-MM-DD HH:mm:ss' string to `new Date()`: ECMAScript
// reads date-time strings *without* an offset as LOCAL time, so the same value
// renders differently depending on where the browser runs. `parseTime` refuses
// to guess — anything without a zone is treated as UTC, which is how Setu
// stores timestamps.

const NAIVE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/

export function parseTime(value) {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  let s = String(value).trim()
  if (NAIVE.test(s)) s = s.replace(' ', 'T') + 'Z'
  const d = new Date(s)
  return Number.isNaN(d.getTime()) ? null : d
}

export function isValidTime(value) {
  return parseTime(value) !== null
}

// Local, human-readable rendering. Returns `fallback` for missing/invalid input
// so a bad row can never print "Invalid Date" in the UI.
export function formatTime(value, fallback = '—', options) {
  const d = parseTime(value)
  if (!d) return fallback
  return d.toLocaleString([], options)
}

export function formatDate(value, fallback = '—', options = { month: 'short', day: 'numeric' }) {
  const d = parseTime(value)
  if (!d) return fallback
  return d.toLocaleDateString([], options)
}

// "3 minutes ago" — mirrors timeAgo() in the server's health route.
const UNITS = [
  ['day', 86400000],
  ['hour', 3600000],
  ['minute', 60000],
  ['second', 1000],
]

export function timeAgo(value, now = Date.now()) {
  const d = parseTime(value)
  if (!d) return '—'
  const diff = now - d.getTime()
  if (diff < 0) return 'just now'
  for (const [unit, ms] of UNITS) {
    if (diff >= ms) {
      const n = Math.floor(diff / ms)
      return `${n} ${unit}${n === 1 ? '' : 's'} ago`
    }
  }
  return 'just now'
}

// Sort helper: invalid/missing timestamps sink to the bottom, never NaN.
export function timeValue(value) {
  const d = parseTime(value)
  return d ? d.getTime() : -Infinity
}
