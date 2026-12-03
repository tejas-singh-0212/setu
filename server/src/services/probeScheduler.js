// Probe scheduler — one timer per active monitor + scheduled hooks (C2).
//
// Timers, not cron: a monitor's interval is stored in seconds, and a 30-second
// probe has to run every 30 seconds — which a 5-field cron expression cannot
// express (its smallest unit is a minute).
//
// Every tick re-reads the monitor row, so edits to the URL, timeout or retries
// apply from the next probe on. A changed interval is noticed by the refresh
// loop and the timer is rebuilt, so nothing needs a server restart.

const fs = require('fs')
const path = require('path')
const { pool } = require('../lib/db')
const { normalizeIntervalSec } = require('./probeLogic')

const REFRESH_MS = 30000 // pick up new / paused / re-timed monitors within 30s

// monitorId → { intervalSec, timer, running }
const tasks = new Map()

function stopTask(monitorId) {
  const entry = tasks.get(monitorId)
  if (!entry) return
  clearInterval(entry.timer)
  tasks.delete(monitorId)
}

async function runOnce(monitorId) {
  const entry = tasks.get(monitorId)
  // Never let a slow probe pile up behind itself.
  if (!entry || entry.running) return
  entry.running = true
  try {
    // Fresh row: the monitor may have been edited, paused or deleted since the
    // timer was created.
    const { rows } = await pool.query(
      `SELECT * FROM monitor WHERE id = $1 AND status = 'active'`,
      [monitorId]
    )
    if (!rows.length) {
      stopTask(monitorId)
      return
    }
    const { runProbe } = require('./probes')
    await runProbe(rows[0])
  } catch (e) {
    console.error(`Scheduled probe failed for monitor ${monitorId}:`, e.message)
  } finally {
    // Only clear the flag if this is still the live entry — a reschedule may
    // already have replaced it.
    const current = tasks.get(monitorId)
    if (current === entry) current.running = false
  }
}

function startTask(monitor) {
  stopTask(monitor.id) // never leave an orphaned timer behind
  const intervalSec = normalizeIntervalSec(monitor.interval_sec)
  const entry = { intervalSec, timer: null, running: false }
  tasks.set(monitor.id, entry)
  entry.timer = setInterval(() => {
    runOnce(monitor.id)
  }, intervalSec * 1000)
  console.log(`Probe timer started for ${monitor.name || monitor.id}: every ${intervalSec}s`)
  // Probe once straight away so a restart does not leave the monitor blind for
  // a whole interval.
  runOnce(monitor.id)
}

async function doRefresh() {
  try {
    const { rows } = await pool.query(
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
}

function init() {
  refreshMonitors()
  setInterval(refreshMonitors, REFRESH_MS)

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
      setInterval(tick, intervalMs)
      tick() // run once at boot so checks exist without waiting a full interval
      console.log(`Scheduled hook "${hook.name}" started: ${intervalMs}ms interval`)
    }
  } catch (e) {
    console.error('Failed to load scheduled hooks:', e)
  }
}

module.exports = { init, refresh: refreshMonitors, stopAll }
