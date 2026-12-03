// Transaction-scoped advisory lock.
//
// Several detectors follow a "does one already exist? then insert" pattern
// (latency / error / drift / SSL incidents, recommendation cards). Two probes
// of the same monitor can run at the same time — a scheduled tick and a
// "Run Probe Now", or two timers after an interval change — and without a lock
// both can pass the SELECT and both insert, leaving duplicate open incidents.
//
// withAdvisoryLock(key, fn) runs fn(client) inside a transaction that first
// takes pg_advisory_xact_lock(hashtext(key)). Concurrent callers with the same
// key queue up, and the lock is released by COMMIT/ROLLBACK, so fn must run
// every query on the client it is given.
//
// The lock is held for the whole transaction, so keep fn short: a few
// statements on one client, never a network call.

const { pool: apiPool, backgroundPool } = require('./db')

async function withAdvisoryLock(key, fn, pool = apiPool) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key])
    const result = await fn(client)
    await client.query('COMMIT')
    client.release()
    return result
  } catch (e) {
    // Roll back so the lock is released. If that fails too — the connection
    // died, or the statement that timed out is still running on the server —
    // the connection is destroyed instead of going back into the pool with an
    // open transaction for the next request to inherit.
    let broken = false
    try {
      await client.query('ROLLBACK')
    } catch {
      broken = true
    }
    client.release(broken ? e : undefined)
    throw e
  }
}

// Same lock on the background pool, for the detectors that run after a probe.
const withBackgroundAdvisoryLock = (key, fn) => withAdvisoryLock(key, fn, backgroundPool)

module.exports = { withAdvisoryLock, withBackgroundAdvisoryLock }
