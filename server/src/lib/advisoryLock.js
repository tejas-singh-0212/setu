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

const { pool } = require('./db')

async function withAdvisoryLock(key, fn) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key])
    const result = await fn(client)
    await client.query('COMMIT')
    return result
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

module.exports = { withAdvisoryLock }
