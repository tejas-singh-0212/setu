// API client — fetch wrapper with credentials + JSON.
// Paths may be given with or without the /api prefix; it is added once.
// Works both behind the Vite proxy and when Express serves the built client.

import { clearSessionCheck } from './session'

// A request that never answers must not leave the page spinning until the
// proxy gives up. Abort it and say what happened.
const TIMEOUT_MS = 30000
// One retry for reads, after a short pause.
const RETRY_DELAY_MS = 600

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function fetchWithTimeout(url, opts) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    return await fetch(url, { ...opts, signal: controller.signal })
  } catch (err) {
    if (err?.name === 'AbortError') {
      const e = new Error(`The server did not answer within ${TIMEOUT_MS / 1000} seconds`)
      e.kind = 'timeout'
      throw e
    }
    // fetch only rejects for network-level failures (offline, DNS, connection
    // reset). An HTTP error status is a response, handled below.
    const e = new Error('Setu could not reach the server')
    e.kind = 'network'
    throw e
  } finally {
    clearTimeout(timer)
  }
}

// A cold function, a query queueing behind a lock or a dropped connection
// clears in well under a second, and a page should not show an error for that.
// Reads are safe to repeat; writes are never repeated.
const retryable = (method, res, err) =>
  method === 'GET' && (err ? err.kind === 'network' : res.status >= 500)

async function send(method, url, opts) {
  let res
  try {
    res = await fetchWithTimeout(url, opts)
  } catch (err) {
    if (!retryable(method, null, err)) throw err
    await wait(RETRY_DELAY_MS)
    return fetchWithTimeout(url, opts) // a second failure is the one the caller sees
  }
  if (!retryable(method, res, null)) return res
  await wait(RETRY_DELAY_MS)
  return fetchWithTimeout(url, opts)
}

async function request(method, path, body) {
  const normalized = path.startsWith('/api') ? path : `/api${path.startsWith('/') ? path : `/${path}`}`
  const opts = {
    method,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
  }
  if (body !== undefined) opts.body = JSON.stringify(body)

  const res = await send(method, normalized, opts)
  if (res.status === 401 && !normalized.startsWith('/api/auth/')) {
    // The session is gone (expired, or signed out in another tab). Drop the
    // route guard's cached answer and start again from the sign-in page.
    clearSessionCheck()
    if (!window.location.pathname.startsWith('/login')) window.location.assign('/login')
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    const e = new Error(err.message || err.error || `Request failed (${res.status})`)
    e.status = res.status
    throw e
  }
  if (res.status === 204) return null
  return res.json()
}

export const get = (path) => request('GET', path)
export const post = (path, body) => request('POST', path, body)
export const put = (path, body) => request('PUT', path, body)
export const patch = (path, body) => request('PATCH', path, body)
export const del = (path) => request('DELETE', path)
