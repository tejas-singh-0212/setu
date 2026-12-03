// Express bootstrap — port 4000 · JSON body · CORS · sessions · Passport ·
// auto-mounted routes (C1) · probe scheduler · static client build · error handler

require('dotenv').config()
const path = require('path')
const fs = require('fs')
const express = require('express')
const cors = require('cors')
const session = require('express-session')
const connectPgSession = require('connect-pg-simple')(session)
const { pool } = require('./lib/db')
const { normalizeOrigin } = require('./lib/urls')
const passport = require('passport')
const errorHandler = require('./middleware/errorHandler')

const app = express()
const PORT = process.env.PORT || 4000

// One failed async request must not take the whole backend down (Express 4
// does not catch rejected promises from async routes on its own).
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection (server kept alive):', (reason && reason.stack) || reason)
})

// ---------- Middleware ----------
// Behind a TLS-terminating proxy the request reaches Express over plain HTTP
// with X-Forwarded-Proto: https. Trusting that one hop lets express-session mark
// the cookie Secure in the deployed setup ("auto"), while plain-HTTP local
// development keeps working.
app.set('trust proxy', 1)

app.use(express.json())

// API responses are never cacheable. The deployed frontend proxies /api to
// this server, and an edge that is free to store a response would replay an
// OAuth redirect — with its one-time `state` and its Set-Cookie — to the next
// visitor, and serve stale data to everyone else.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})

// CORS — dev (Vite on 5173) and single-origin (4000) both allowed with cookies
const origins = new Set(
  [process.env.CLIENT_URL, 'http://localhost:5173', 'http://localhost:4000']
    .filter(Boolean)
    .map((origin) => normalizeOrigin(origin, origin))
)
app.use(
  cors({
    origin: (origin, cb) => cb(null, !origin || origins.has(origin)),
    credentials: true,
  })
)

// Session store → Postgres via connect-pg-simple
// Refuse to boot production with the dev-default secret (session forgery risk).
const SESSION_SECRET = process.env.SESSION_SECRET || 'setu-dev-secret-change-me'
if (
  process.env.NODE_ENV === 'production' &&
  (SESSION_SECRET === 'setu-dev-secret-change-me' || SESSION_SECRET.length < 32)
) {
  throw new Error(
    'SESSION_SECRET must be set to a long random value in production — e.g. `openssl rand -hex 32`'
  )
}
app.use(
  session({
    store: new connectPgSession({ pool, tableName: 'session' }),
    secret: SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    // 'auto' → Secure whenever the request is HTTPS (directly or through the
    // trusted proxy), so the session id never travels over cleartext in prod.
    cookie: { maxAge: 24 * 60 * 60 * 1000, sameSite: 'lax', secure: 'auto' }, // 1 day
  })
)

app.use(passport.initialize())
app.use(passport.session())

// ---------- Route auto-mount (C1) ----------
// Any file `server/src/routes/<name>.js` exporting an Express router is
// mounted at `/api/<name>`. Directory is resolved relative to THIS file so
// the server boots no matter which cwd it is started from.
const routesDir = path.join(__dirname, 'routes')
const routeFiles = fs.readdirSync(routesDir).filter((f) => f.endsWith('.js'))
routeFiles.forEach((file) => {
  const router = require(path.join(routesDir, file))
  app.use(`/api/${file.replace('.js', '')}`, router)
})

// ---------- Health ----------
app.get('/api/ping', (req, res) => res.json({ ok: true, timestamp: new Date().toISOString() }))

// Unknown API paths → JSON 404 (before the SPA fallback)
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }))

// ---------- Built client (single-origin mode) ----------
// When client/dist exists, Express serves the SPA — one URL for the demo,
// no dev proxy involved. Unknown /api paths still 404 as JSON.
const clientDist = path.join(__dirname, '../../client/dist')
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist))
  app.get(/^(?!\/api\/).*/, (req, res) => {
    res.sendFile(path.join(clientDist, 'index.html'))
  })
}

// ---------- Error handler (last) ----------
app.use(errorHandler)

// ---------- Start server ----------
// Vercel runs the exported app itself and owns the port: a second listener on
// PORT collides with the runtime and takes the function down. Everywhere else
// (local dev, a VM, a container) the server listens on PORT as usual.
module.exports = app

if (!process.env.VERCEL) {
  app.listen(PORT, () => {
    console.log(`Setu server listening on http://localhost:${PORT}`)
    if (fs.existsSync(clientDist)) console.log(`Serving built client from client/dist`)
  })
}

// Initialize probe scheduler (per-monitor timers + scheduled hooks)
require('./services/probeScheduler').init()
