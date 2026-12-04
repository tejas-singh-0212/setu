// Run with: node --test server/test
//
// The scheduler is driven with a stubbed pool and a stubbed probe, so no
// database and no network are involved.
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://postgres:postgres@127.0.0.1:5432/postgres'
delete process.env.VERCEL

const test = require('node:test')
const assert = require('node:assert/strict')
const db = require('../src/lib/db')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Five active monitors, and a probe that takes long enough for the next one to
// start while it is still running.
const MONITORS = [1, 2, 3, 4, 5].map((n) => ({ id: `m${n}`, name: `monitor ${n}`, interval_sec: 60, status: 'active' }))

let active = 0
let maxActive = 0
const ran = []
const reads = []

db.backgroundPool.connect = async () => ({
  query: async (text, params) => {
    reads.push({ text, params })
    if (text.includes('FROM monitor WHERE id = $1')) return { rows: MONITORS.filter((m) => m.id === params[0]) }
    return { rows: MONITORS }
  },
  release: () => {},
})

// Replace services/probes before the scheduler requires it (it does so lazily,
// inside runOnce).
const probesPath = require.resolve('../src/services/probes')
require.cache[probesPath] = {
  id: probesPath,
  filename: probesPath,
  loaded: true,
  exports: {
    runProbe: async (monitor) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      ran.push(monitor.id)
      await sleep(40)
      active -= 1
    },
  },
}

// The scheduler reads process.env.VERCEL once, when it is loaded.
function loadScheduler({ serverless }) {
  if (serverless) process.env.VERCEL = '1'
  else delete process.env.VERCEL
  delete require.cache[require.resolve('../src/services/probeScheduler')]
  return require('../src/services/probeScheduler')
}

const started = []
test.after(async () => {
  for (const s of started) s.stopAll()
  delete process.env.VERCEL
  await db.pool.end()
  await db.backgroundPool.end()
})

test('a start probes every active monitor but never more than two at once', async () => {
  const scheduler = loadScheduler({ serverless: false })
  started.push(scheduler)
  ran.length = 0; active = 0; maxActive = 0; reads.length = 0

  await scheduler.refresh()
  for (let i = 0; i < 100 && ran.length < MONITORS.length; i++) await sleep(20)

  assert.deepEqual([...ran].sort(), MONITORS.map((m) => m.id).sort())
  assert.equal(maxActive, scheduler.MAX_CONCURRENT_PROBES)
  // Each probe re-reads its own monitor row on the background pool.
  assert.equal(reads.filter((r) => r.text.includes('FROM monitor WHERE id = $1')).length, MONITORS.length)

  scheduler.stopAll()
  const before = ran.length
  await sleep(120)
  assert.equal(ran.length, before, 'stopAll leaves no timer behind')
})

test('a cold serverless start holds the first probes back, and stopAll cancels them', async () => {
  const scheduler = loadScheduler({ serverless: true })
  started.push(scheduler)
  ran.length = 0; active = 0; maxActive = 0

  await scheduler.refresh()
  // The requests that woke this instance get the pooler to themselves.
  await sleep(200)
  assert.equal(ran.length, 0, 'no probe in the first moments of a cold instance')

  scheduler.stopAll()
  await sleep(200)
  assert.equal(ran.length, 0, 'the pending first probes are cancelled')
})
