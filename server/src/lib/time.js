// Time handling — one place that decides how timestamps leave the process.
//
// Why this exists: every app column is TIMESTAMPTZ (see setup-db.sql), and the
// node-postgres driver parses those into correct JS Dates. Plain TIMESTAMP
// columns, on the other hand, are parsed as *server-local* wall-clock time —
// on a machine in Asia/Kolkata reading a UTC-written column that silently
// shifts every timestamp by the machine's UTC offset (5h30m in IST).
//
// Rules enforced here:
//   1. Timestamps are serialised as RFC 3339 with an explicit Z / offset, never
//      as a bare 'YYYY-MM-DD HH:mm:ss' string the browser would read as local.
//   2. Anything unparseable becomes null instead of an Invalid Date that would
//      serialise to null mid-payload or render as "Invalid Date" in the UI.
//   3. Clients parse with the same helper, so a value is never interpreted
//      differently on the server and in the browser.

// A date-time with no zone designator: '2026-01-02 03:04:05[.ffffff]'.
// ECMAScript would read this as *local* time; Setu stores UTC, so say so.
const NAIVE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?$/

// Stored values arrive either as a JS Date (pg) or as an ISO/cast string.
function toIso(value) {
  if (value === null || value === undefined || value === '') return null
  let d
  if (value instanceof Date) {
    d = value
  } else {
    let s = String(value).trim()
    if (NAIVE.test(s)) s = s.replace(' ', 'T') + 'Z'
    d = new Date(s)
  }
  if (Number.isNaN(d.getTime())) return null
  return d.toISOString()
}

// Millisecond epoch — handy for sorting and "x ago" maths.
function toEpoch(value) {
  const iso = toIso(value)
  return iso === null ? null : Date.parse(iso)
}

// Returns a copy of `row` with the listed columns replaced by ISO strings.
// Missing/unknown columns are left untouched, so callers can pass a superset.
function isoFields(row, fields) {
  if (!row) return row
  const out = { ...row }
  for (const f of fields) {
    if (f in out) out[f] = toIso(out[f])
  }
  return out
}

module.exports = { toIso, toEpoch, isoFields }
