// Probe scheduler — one timer per active monitor + scheduled hooks (C2).
//
// Timers, not cron: a monitor's interval is stored in seconds, and a 30-second
// probe has to run every 30 seconds — which a 5-field cron expression cannot
// express (its smallest unit is a minute).
//
// Every tick re-reads the monitor row, so edits to the URL, timeout or retries
// apply from the next probe on. A changed interval is noticed by the refresh
// loop and the timer is rebuilt, so nothing needs a server restart.
//
// Probes run on the background pool (lib/db.js) and at most MAX_CONCURRENT_PROBES
// at a time, so a cold start — which fires one probe per active monitor — can
// never crowd out the requests that are trying to render a page.

const fs = require('fs')
const path = require('path')
const { background } = require('../lib/db')
const { normalizeIntervalSec } = require('./probeLogic')

const { query } = background

const REFRESH_MS = 30000 // pick up new / paused / re-timed monitors within 30s

// Six monitors starting at once meant six HTTP requests, six TLS handshakes
// and a burst of writes competing with the first page load of a cold instance.
// Two keeps every monitor fresh and the instance calm.
const MAX_CONCURRENT_PROBES = 2

// A serverless instance is cold exactly when someone has just opened the app:
// the requests that woke it are opening their own database connections, and
// every probe fired at boot competes with them for the same pooler. So on
// Vercel the first probe of each monitor waits a few seconds, staggered, and
// the scheduled hooks run their first sweep a minute later instead of at boot.
const IS_SERVERLESS = Boolean(process.env.VERCEL)
const COLD_START_WINDOW_MS = 30000
const FIRST_PROBE_MIN_MS = 8000
const FIRST_PROBE_JITTER_MS = 12000
const BOOT_HOOK_DELAY_MS = 60000
const bootedAt = Date.now()

// monitorId → { intervalSec, timer }
const tasks = new Map()
// Monitors with a probe in flight. Kept apart from `tasks` on purpose: a
// reschedule rebuilds the timer entry, and an in-flight probe has to keep
// blocking the next run when that happens.
const inFlight = new Set()

// Interval handles owned by init(), so stopAll() can really stop everything.
let refreshTimer = null
const hookTimers = []

// ---- Probe slots: at most MAX_CONCURRENT_PROBES scheduled probes at once ----
let activeProbes = 0
const waitingProbes = []

function acquireSlot() {
  if (activeProbes < MAX_CONCURRENT_PROBES) {
    activeProbes += 1
    return Promise.resolve()
  }
  return new Promise((resolve) => waitingProbes.push(resolve))
}

function releaseSlot() {
  const next = waitingProbes.shift()
  if (next) next() // the slot passes straight to the next waiter
  else activeProbes -= 1
}

function stopTask(monitorId) {
  const entry = tasks.get(monitorId)
  if (!entry) return
  clearInterval(entry.timer)
  if (entry.first) clearTimeout(entry.first)
  tasks.delete(monitorId)
}

async function runOnce(monitorId) {
  // Never let a slow probe pile up behind itself — including right after a
  // reschedule, when the timer has just been rebuilt.
  if (!tasks.has(monitorId) || inFlight.has(monitorId)) return
  inFlight.add(monitorId)
  try {
    await acquireSlot()
    try {
      // Paused or deleted while it waited for a slot.
      if (!tasks.has(monitorId)) return
      // Fresh row: the monitor may have been edited, paused or deleted since
      // the timer was created.
      const { rows } = await query(
        `SELECT * FROM monitor WHERE id = $1 AND status = 'active'`,
        [monitorId]
      )
      if (!rows.length) {
        stopTask(monitorId)
        return
      }
      const { runProbe } = require('./probes')
      await runProbe(rows[0])
    } finally {
      releaseSlot()
    }
  } catch (e) {
    console.error(`Scheduled probe failed for monitor ${monitorId}:`, e.message)
  } finally {
    inFlight.delete(monitorId)
  }
}

function startTask(monitor) {
  const alreadyRunning = inFlight.has(monitor.id)
  stopTask(monitor.id) // never leave an orphaned timer behind
  const intervalSec = normalizeIntervalSec(monitor.interval_sec)
  const entry = { intervalSec, timer: null, first: null }
  tasks.set(monitor.id, entry)
  entry.timer = setInterval(() => {
    runOnce(monitor.id)
  }, intervalSec * 1000)
  console.log(`Probe timer started for ${monitor.name || monitor.id}: every ${intervalSec}s`)
  // Probe once straight away so a restart — or a new interval — does not leave
  // the monitor blind for a whole interval. Skipped when one is already in
  // flight: that probe is the "now" run, and a second one would race it.
  if (alreadyRunning) return
  if (!IS_SERVERLESS || Date.now() - bootedAt > COLD_START_WINDOW_MS) {
    runOnce(monitor.id)
    return
  }
  entry.first = setTimeout(() => {
    entry.first = null
    runOnce(monitor.id)
  }, FIRST_PROBE_MIN_MS + Math.floor(Math.random() * FIRST_PROBE_JITTER_MS))
}

async function doRefresh() {
  try {
    const { rows } = await query(
      `SELECT id, name, interval_sec FROM monitor WHERE status = 'active' ORDER BY created_at`
    )
    const seen = new Set()
    for (const monitor of rows) {
      seen.add(monitor.id)
      const entry = tasks.get(monitor.id)
      if (!entry) {
        startTask(monitor)
      } else if (entry.intervalSec !== normalizeIntervalSec(monitor.interval_sec)) {
        // Interval edited — rebuild the timer instead of waiting for a restart.
        startTask(monitor)
      }
    }
    for (const id of [...tasks.keys()]) {
      if (!seen.has(id)) stopTask(id) // paused or deleted
    }
  } catch (e) {
    console.error('Failed to refresh monitor timers:', e.message)
  }
}

// One refresh at a time: the interval and the route handlers can both ask.
let refreshing = null
function refreshMonitors() {
  if (!refreshing) {
    refreshing = doRefresh().finally(() => {
      refreshing = null
    })
  }
  return refreshing
}

function stopAll() {
  for (const id of [...tasks.keys()]) stopTask(id)
  // Probes still queueing for a slot see that their task is gone and leave.
  for (const resolve of waitingProbes.splice(0)) resolve()
  if (refreshTimer) {
    clearInterval(refreshTimer)
    refreshTimer = null
  }
  for (const timer of hookTimers.splice(0)) clearInterval(timer)
}

function init() {
  refreshMonitors()
  if (!refreshTimer) refreshTimer = setInterval(refreshMonitors, REFRESH_MS)

  // Load scheduled hooks
  const hooksDir = path.join(__dirname, '../hooks/scheduled')
  try {
    const hookFiles = fs.readdirSync(hooksDir).filter((f) => f.endsWith('.js'))
    for (const file of hookFiles) {
      const hook = require(path.join(hooksDir, file))
      const intervalMs = hook.intervalMs || 3600000 // default 1h
      const tick = () => {
        Promise.resolve()
          .then(() => hook.run())
          .catch((e) => console.error(`Scheduled hook "${hook.name}" failed:`, e))
      }
      hookTimers.push(setInterval(tick, intervalMs))
      if (IS_SERVERLESS) {
        // Not at boot: every cold instance would repeat the whole sweep at the
        // moment someone is trying to load a page. One minute later, if the
        // instance is still alive, it runs as usual.
        hookTimers.push(setTimeout(tick, BOOT_HOOK_DELAY_MS + Math.floor(Math.random() * 15000)))
      } else {
        tick() // run once at boot so checks exist without waiting a full interval
      }
      console.log(`Scheduled hook "${hook.name}" started: ${intervalMs}ms interval`)
    }
  } catch (e) {
    console.error('Failed to load scheduled hooks:', e)
  }
}

module.exports = { init, refresh: refreshMonitors, stopAll, MAX_CONCURRENT_PROBES }
