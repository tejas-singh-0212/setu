// Centralized error handler — logs full detail, returns a safe message to clients.

module.exports = (err, req, res, next) => {
  const status = err.status || 500

  // Log the real error server-side; that is where debugging happens. A rejected
  // request (400/404/429) is the caller's mistake, not a server fault: one line,
  // no stack. Anything else gets the full stack.
  if (status >= 500) {
    console.error('ERROR:', err.stack || err.message || err)
  } else {
    console.warn(`${status} ${req.method} ${req.originalUrl}: ${err.message}`)
  }

  // If a response already started (streaming, sendFile mid-flight), Express must
  // close the connection itself. Returning here avoids "headers already sent".
  if (res.headersSent) return next(err)

  // In production, a 5xx message can leak infrastructure detail — a pg failure
  // says "connect ECONNREFUSED <host>:<port>", which exposes the DB endpoint to
  // any caller of the API. Deliberate client errors (4xx) keep their message.
  const message =
    process.env.NODE_ENV === 'production' && status >= 500
      ? 'Internal Server Error'
      : err.message || 'Internal Server Error'

  res.status(status).json({ error: message })
}
