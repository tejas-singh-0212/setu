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

test.after(async () => {
  await db.pool.end()
  await db.backgroundPool.end()
})

test('a write is one statement — no BEGIN/COMMIT around it', async () => {
  const calls = []
  const restore = stub(db.pool, 'query', async (text, params) => { calls.push({ text, params }); return { rows: [] } })
  try {
    await db.execute('UPDATE monitor SET health_score = $2 WHERE id = $1', ['id', 1])
  } finally {
    restore()
  }
  // The old helper ran BEGIN, the statement, COMMIT: three round trips, and the
  // row lock stayed held for the two gaps between them.
  assert.equal(calls.length, 1)
  assert.equal(calls[0].text, 'UPDATE monitor SET health_score = $2 WHERE id = $1')
  assert.deepEqual(calls[0].params, ['id', 1])
})

test('a read is one statement on the same pool', async () => {
  const calls = []
  const restore = stub(db.pool, 'query', async (text) => { calls.push(text); return { rows: [{ n: 1 }] } })
  try {
    const result = await db.query('SELECT 1 AS n')
    assert.deepEqual(result.rows, [{ n: 1 }])
  } finally {
    restore()
  }
  assert.deepEqual(calls, ['SELECT 1 AS n'])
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
  const restoreApi = stub(db.pool, 'query', async (text) => { api.push(text); return { rows: [] } })
  const restoreBg = stub(db.backgroundPool, 'query', async (text) => { bg.push(text); return { rows: [] } })
  try {
    await db.background.query('SELECT 1')
    await db.background.execute('UPDATE probe SET ok = true')
    await db.query('SELECT 2')
  } finally {
    restoreApi(); restoreBg()
  }
  assert.deepEqual(bg, ['SELECT 1', 'UPDATE probe SET ok = true'])
  assert.deepEqual(api, ['SELECT 2'])
})

const fakeClient = (calls, { rollbackFails = false } = {}) => ({
  query: async (text) => {
    calls.push(text)
    if (rollbackFails && text === 'ROLLBACK') throw new Error('Query read timeout')
    return { rows: [] }
  },
  release: (err) => { calls.push(err ? `RELEASED WITH ERROR: ${err.message}` : 'RELEASED') },
})

test('an advisory lock is taken, the work runs on that client, then it is released', async () => {
  const calls = []
  const restore = stub(db.pool, 'connect', async () => fakeClient(calls))
  try {
    await withAdvisoryLock('anomaly-incident:m1:latency', async (client) => {
      await client.query('SELECT id FROM incident')
    })
  } finally {
    restore()
  }
  assert.deepEqual(calls, [
    'BEGIN',
    'SELECT pg_advisory_xact_lock(hashtext($1))',
    'SELECT id FROM incident',
    'COMMIT',
    'RELEASED',
  ])
})

test('a background advisory lock uses the background pool', async () => {
  const api = []
  const bg = []
  const restoreApi = stub(db.pool, 'connect', async () => fakeClient(api))
  const restoreBg = stub(db.backgroundPool, 'connect', async () => fakeClient(bg))
  try {
    await withBackgroundAdvisoryLock('drift:m1', async (client) => { await client.query('SELECT 1') })
  } finally {
    restoreApi(); restoreBg()
  }
  assert.deepEqual(api, [])
  assert.deepEqual(bg, ['BEGIN', 'SELECT pg_advisory_xact_lock(hashtext($1))', 'SELECT 1', 'COMMIT', 'RELEASED'])
})

test('a failed lock holder rolls back and still releases its connection', async () => {
  const calls = []
  const restore = stub(db.pool, 'connect', async () => fakeClient(calls))
  await assert.rejects(
    withAdvisoryLock('k', async () => { throw new Error('boom') }),
    /boom/,
  )
  restore()
  assert.deepEqual(calls.slice(-2), ['ROLLBACK', 'RELEASED'])
})

test('a connection that cannot be rolled back is destroyed, not pooled', async () => {
  const calls = []
  const restore = stub(db.pool, 'connect', async () => fakeClient(calls, { rollbackFails: true }))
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
