// Run with: node --test server/test
//
// The pools are created without connecting, so no database is needed here.
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/postgres'

const test = require('node:test')
const assert = require('node:assert/strict')
const db = require('../src/lib/db')
const { withAdvisoryLock, withBackgroundAdvisoryLock } = require('../src/lib/advisoryLock')

const stub = (obj, name, fn) => {
  const original = obj[name]
  obj[name] = fn
  return () => { obj[name] = original }
}

// A pool client that records what it was asked to do.
const fakeClient = (calls, { failWith = null } = {}) => ({
  query: async (text, params) => {
    calls.push({ text, params })
    if (failWith && text !== 'ROLLBACK') throw failWith
    return { rows: [{ n: 1 }] }
  },
  release: (err) => { calls.push(err ? `RELEASED WITH ERROR: ${err.message}` : 'RELEASED') },
})
const connectsTo = (calls, opts) => async () => fakeClient(calls, opts)

test.after(async () => {
  await db.pool.end()
  await db.backgroundPool.end()
})

test('a write is one statement — no BEGIN/COMMIT around it', async () => {
  const calls = []
  const restore = stub(db.pool, 'connect', connectsTo(calls))
  try {
    await db.execute('UPDATE monitor SET health_score = $2 WHERE id = $1', ['id', 1])
  } finally {
    restore()
  }
  // The old helper ran BEGIN, the statement, COMMIT: three round trips, and the
  // row lock stayed held for the two gaps between them.
  assert.deepEqual(calls.map((c) => c.text ?? c), ['UPDATE monitor SET health_score = $2 WHERE id = $1', 'RELEASED'])
  assert.deepEqual(calls[0].params, ['id', 1])
})

test('a read is one statement on the same pool', async () => {
  const calls = []
  const restore = stub(db.pool, 'connect', connectsTo(calls))
  try {
    const result = await db.query('SELECT 1 AS n')
    assert.deepEqual(result.rows, [{ n: 1 }])
  } finally {
    restore()
  }
  assert.deepEqual(calls.map((c) => c.text ?? c), ['SELECT 1 AS n', 'RELEASED'])
})

test('both pools fail fast instead of queueing for ever', () => {
  for (const p of [db.pool, db.backgroundPool]) {
    assert.ok(p.options.connectionTimeoutMillis > 0, 'connectionTimeoutMillis must be set')
    assert.ok(p.options.query_timeout > 0, 'query_timeout must be set')
  }
})

test('background work has its own, smaller pool', () => {
  assert.notEqual(db.pool, db.backgroundPool)
  assert.ok(db.backgroundPool.options.max < db.pool.options.max)
  assert.equal(db.background.pool, db.backgroundPool)
})

test('the background helpers run on the background pool', async () => {
  const api = []
  const bg = []
  const restoreApi = stub(db.pool, 'connect', connectsTo(api))
  const restoreBg = stub(db.backgroundPool, 'connect', connectsTo(bg))
  try {
    await db.background.query('SELECT 1')
    await db.background.execute('UPDATE probe SET ok = true')
    await db.query('SELECT 2')
  } finally {
    restoreApi(); restoreBg()
  }
  assert.deepEqual(api.map((c) => c.text ?? c), ['SELECT 2', 'RELEASED'])
  assert.deepEqual(bg.map((c) => c.text ?? c), ['SELECT 1', 'RELEASED', 'UPDATE probe SET ok = true', 'RELEASED'])
})

test('a statement that times out takes its connection out of the pool', async () => {
  const calls = []
  const restore = stub(db.pool, 'connect', connectsTo(calls, { failWith: new Error('Query read timeout') }))
  await assert.rejects(db.query('SELECT 1'), /Query read timeout/)
  restore()
  // pg gives up on the client side but the server keeps running the statement,
  // so this connection must not be handed to the next request.
  assert.equal(calls.at(-1), 'RELEASED WITH ERROR: dropped after a query timeout')
})

test('an ordinary error keeps the connection', async () => {
  const calls = []
  const restore = stub(db.pool, 'connect', connectsTo(calls, { failWith: new Error('boom') }))
  await assert.rejects(db.query('SELECT 1'), /boom/)
  restore()
  assert.equal(calls.at(-1), 'RELEASED')
})

const LIMITS = `SELECT set_config('statement_timeout', $1, true),
              set_config('idle_in_transaction_session_timeout', $2, true)`
const LOCK = 'SELECT pg_advisory_xact_lock(hashtext($1))'

test('an advisory lock is taken, the work runs on that client, then it is released', async () => {
  const calls = []
  const restore = stub(db.pool, 'connect', connectsTo(calls))
  try {
    await withAdvisoryLock('anomaly-incident:m1:latency', async (client) => {
      await client.query('SELECT id FROM incident')
    })
  } finally {
    restore()
  }
  assert.deepEqual(calls.map((c) => c.text ?? c), ['BEGIN', LIMITS, LOCK, 'SELECT id FROM incident', 'COMMIT', 'RELEASED'])
  // The lock is bounded on the server too: 10 s for a statement, 5 s of silence.
  // The limits are set in their own statement, so they also bound the wait for
  // the lock itself.
  assert.deepEqual(calls[1].params, ['10000', '5000'])
  assert.deepEqual(calls[2].params, ['anomaly-incident:m1:latency'])
})

test('a background advisory lock uses the background pool', async () => {
  const api = []
  const bg = []
  const restoreApi = stub(db.pool, 'connect', connectsTo(api))
  const restoreBg = stub(db.backgroundPool, 'connect', connectsTo(bg))
  try {
    await withBackgroundAdvisoryLock('drift:m1', async (client) => { await client.query('SELECT 1') })
  } finally {
    restoreApi(); restoreBg()
  }
  assert.deepEqual(api, [])
  assert.deepEqual(bg.map((c) => c.text ?? c), ['BEGIN', LIMITS, LOCK, 'SELECT 1', 'COMMIT', 'RELEASED'])
})

test('a failed lock holder rolls back and still releases its connection', async () => {
  const calls = []
  const restore = stub(db.pool, 'connect', connectsTo(calls))
  await assert.rejects(
    withAdvisoryLock('k', async () => { throw new Error('boom') }),
    /boom/,
  )
  restore()
  assert.deepEqual(calls.slice(-2).map((c) => c.text ?? c), ['ROLLBACK', 'RELEASED'])
})

test('a connection that cannot be rolled back is destroyed, not pooled', async () => {
  const calls = []
  const restore = stub(db.pool, 'connect', async () => ({
    query: async (text) => {
      calls.push(text)
      if (text === 'ROLLBACK') throw new Error('Query read timeout')
      return { rows: [] }
    },
    release: (err) => { calls.push(err ? `RELEASED WITH ERROR: ${err.message}` : 'RELEASED') },
  }))
  // The original error is the one the caller sees, not the rollback failure.
  await assert.rejects(
    withAdvisoryLock('k', async () => { throw new Error('boom') }),
    /boom/,
  )
  restore()
  // A healthy connection is released plainly; one that still has an open
  // transaction is handed back with an error so the pool closes it.
  assert.deepEqual(calls.slice(-2), ['ROLLBACK', 'RELEASED WITH ERROR: boom'])
})
