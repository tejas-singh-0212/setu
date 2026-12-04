// Transaction-scoped advisory lock.
//
// Several detectors follow a "does one already exist? then insert" pattern
// (latency / error / drift / SSL incidents, recommendation cards). Two probes
// of the same monitor can run at the same time — a scheduled tick and a
// "Run Probe Now", or two serverless instances with their own timers — and
// without a lock both can pass the SELECT and both insert, leaving duplicate
// open incidents.
//
// withAdvisoryLock(key, fn) runs fn(client) inside a transaction that first
// takes pg_advisory_xact_lock(hashtext(key)). Concurrent callers with the same
// key queue up, and the lock is released by COMMIT/ROLLBACK, so fn must run
// every query on the client it is given.
//
// The lock is held for the whole transaction, so keep fn short: a few
// statements on one client, never a network call.
//
// A serverless instance can be frozen between two statements. Left alone its
// transaction stays open — holding the lock and a pooler connection — until
// something wakes the instance up, and every other probe of that monitor
// queues behind it. So the transaction also asks Postgres to end itself if a
// statement runs too long or the client goes quiet for too long. Both limits
// are transaction-local, which is what makes them work through a connection
// pooler that hands each transaction to a different backend.

const { pool: apiPool, backgroundPool } = require('./db')

// How long one statement of the locked work may run, including the wait for
// the lock itself. The statements are single-row reads and inserts.
const STATEMENT_TIMEOUT_MS = 10000
// How long the transaction may sit with nothing sent before Postgres closes it.
const IDLE_IN_TRANSACTION_TIMEOUT_MS = 5000

async function withAdvisoryLock(key, fn, pool = apiPool) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    // Two statements on purpose: a timeout set inside a statement does not
    // bound that same statement, so the limits have to be in place before the
    // lock is requested.
    await client.query(
      `SELECT set_config('statement_timeout', $1, true),
              set_config('idle_in_transaction_session_timeout', $2, true)`,
      [String(STATEMENT_TIMEOUT_MS), String(IDLE_IN_TRANSACTION_TIMEOUT_MS)]
    )
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key])
    const result = await fn(client)
    await client.query('COMMIT')
    client.release()
    return result
  } catch (e) {
    // Roll back so the lock is released. If that fails too — the connection
    // died, or Postgres ended the transaction — the connection is destroyed
    // instead of going back into the pool for the next request to inherit.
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
