// Database connections using pg (PostgreSQL client)
//
// Two pools, on purpose:
//   pool            — API requests and the session store.
//   backgroundPool  — scheduled probes, their after-probe hooks and the hourly
//                     dependency checks.
// A probe can be slow, can queue behind a row lock, and on a serverless
// platform can be frozen half-way when the instance is suspended. None of that
// may take the last connection a page request needs, so background work never
// shares the API's connections.
//
// Every helper below runs ONE statement in autocommit. Wrapping a single write
// in BEGIN … COMMIT costs two extra round trips and — worse — keeps the row
// lock and the connection open while the client is between statements. With
// the database in another region that window is hundreds of milliseconds, and
// a suspended instance stretches it to many seconds, so other writers queue
// behind it. Real multi-statement transactions still exist where they are
// needed (lib/advisoryLock.js, services/settings.js) and pass a client.

const { Pool } = require('pg')

const connectionString = process.env.DATABASE_URL

if (!connectionString) {
  throw new Error('DATABASE_URL environment variable is not defined')
}

function intFromEnv(name, fallback) {
  const n = Number(process.env[name])
  return Number.isInteger(n) && n > 0 ? n : fallback
}

function createPool({ max, queryTimeoutMs, connectionTimeoutMs }) {
  const p = new Pool({
    connectionString,
    max,
    idleTimeoutMillis: 30000,
    // A cold serverless instance opens several connections at once, each one a
    // TLS handshake and an authentication round trip to a database that may be
    // on the other side of the planet. Waiting is cheaper than failing: the
    // request that gives up here shows the user an error page.
    connectionTimeoutMillis: connectionTimeoutMs,
    // Client-side ceiling for one statement: after this long the caller gets
    // "Query read timeout" instead of waiting on a lock or a slow far side.
    // It is the backstop, not the fix — nothing here waits on a lock for long
    // because every helper is a single autocommit statement and background
    // work has a pool of its own.
    query_timeout: queryTimeoutMs,
  })

  // An 'error' on an idle client (Supabase pooler dropping idle connections,
  // network blips) would otherwise be an unhandled event → process crash.
  // The pool discards the dead client and opens a fresh one on next query.
  p.on('error', (err) => {
    console.error('PG idle client error (recovered, not fatal):', err.message)
  })

  return p
}

const pool = createPool({
  max: intFromEnv('DB_POOL_MAX', 10),
  queryTimeoutMs: intFromEnv('DB_QUERY_TIMEOUT_MS', 15000),
  connectionTimeoutMs: intFromEnv('DB_CONNECT_TIMEOUT_MS', 10000),
})

const backgroundPool = createPool({
  max: intFromEnv('DB_BACKGROUND_POOL_MAX', 4),
  queryTimeoutMs: intFromEnv('DB_BACKGROUND_QUERY_TIMEOUT_MS', 15000),
  connectionTimeoutMs: intFromEnv('DB_BACKGROUND_CONNECT_TIMEOUT_MS', 10000),
})

// One statement on a checked-out client.
//
// When a statement passes query_timeout, pg gives up on the client side but
// the server keeps running it — and a connection waiting on a lock can sit
// there for minutes. Handing that connection to the next request would make
// every later query on it queue behind the stuck one, so a timed-out
// connection is destroyed and the pool opens a fresh one.
async function run(p, text, params) {
  const client = await p.connect()
  let timedOut = false
  try {
    return await client.query(text, params)
  } catch (e) {
    timedOut = e?.message === 'Query read timeout'
    throw e
  } finally {
    client.release(timedOut ? new Error('dropped after a query timeout') : undefined)
  }
}

// query: read one statement. execute: write one statement. Both are the same
// call now that a single statement needs no explicit transaction; the two
// names stay so call sites still say what they mean.
const helpers = (p) => ({
  query: (text, params) => run(p, text, params),
  execute: (text, params) => run(p, text, params),
})

module.exports = {
  ...helpers(pool),
  pool,
  backgroundPool,
  // Same helpers bound to the background pool, for the probe scheduler, the
  // after-probe hooks and the scheduled dependency checks.
  background: { ...helpers(backgroundPool), pool: backgroundPool },
}
