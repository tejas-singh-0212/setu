// Network guard (SSRF) — shared by monitor creation and every outbound probe.
//
// Checking a URL once at creation is not enough: a public URL can redirect to
// an internal address, and a hostname can be re-pointed at one later (DNS
// rebinding). So every outbound connection resolves the host through
// guardedLookup, which refuses private/loopback/link-local/metadata addresses
// at connect time, and safeFetch re-validates every redirect hop.

const dns = require('dns')
const net = require('net')
const http = require('http')
const https = require('https')

// IPv4: everything that is not globally routable is refused.
function isPrivateIpv4(ip) {
  const [a, b, c] = ip.split('.').map(Number)
  if (a === 0) return true // 0.0.0.0/8 "this network"
  if (a === 10) return true // 10.0.0.0/8
  if (a === 127) return true // loopback
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true // link-local incl. cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24 IETF assignments
  if (a === 192 && b === 0 && c === 2) return true // 192.0.2.0/24 documentation
  if (a === 192 && b === 88 && c === 99) return true // 192.88.99.0/24 6to4 relay
  if (a === 192 && b === 168) return true // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true // 198.51.100.0/24 documentation
  if (a === 203 && b === 0 && c === 113) return true // 203.0.113.0/24 documentation
  if (a >= 224) return true // multicast + reserved + broadcast
  return false
}

// Expand an IPv6 literal to its eight 16-bit groups. Handles "::" compression,
// a trailing dotted-quad (::ffff:127.0.0.1) and the hex form Node's URL parser
// produces for a bracketed literal (::ffff:7f00:1). Returns null when the
// literal cannot be read, so the caller can refuse it instead of guessing.
function ipv6Groups(ip) {
  let s = ip.toLowerCase().split('%')[0] // drop a zone id
  const dotted = s.match(/(?:^|:)(\d{1,3}(?:\.\d{1,3}){3})$/)
  if (dotted) {
    const v4 = dotted[1].split('.').map(Number)
    const hi = ((v4[0] << 8) | v4[1]).toString(16)
    const lo = ((v4[2] << 8) | v4[3]).toString(16)
    s = s.slice(0, -dotted[1].length) + hi + ':' + lo
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  let groups = left
  if (halves.length === 2) {
    const fill = 8 - left.length - right.length
    if (fill < 0) return null
    groups = [...left, ...Array(fill).fill('0'), ...right]
  }
  if (groups.length !== 8) return null
  const out = groups.map((g) => parseInt(g, 16))
  return out.some((n) => Number.isNaN(n)) ? null : out
}

// Two 16-bit groups → the dotted IPv4 address they encode.
const embeddedV4 = (hi, lo) => `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) return isPrivateIpv4(ip)
  if (!net.isIPv6(ip)) return false
  const g = ipv6Groups(ip)
  if (!g) return true // unreadable: refuse rather than allow
  const leadingZeros = (n) => g.slice(0, n).every((x) => x === 0)

  if (leadingZeros(7)) return true // :: (unspecified) and ::1 (loopback)

  // ::ffff:0:0/96 (IPv4-mapped) and ::/96 (IPv4-compatible, deprecated): the
  // low 32 bits are an IPv4 address and must be judged as one. This is the
  // form a bracketed literal takes after URL parsing — "[::ffff:127.0.0.1]"
  // arrives here as "::ffff:7f00:1".
  if (leadingZeros(5) && (g[5] === 0xffff || g[5] === 0)) {
    return isPrivateIpv4(embeddedV4(g[6], g[7]))
  }
  // NAT64 well-known prefix 64:ff9b::/96 carries the IPv4 address in the low 32 bits.
  if (g[0] === 0x0064 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return isPrivateIpv4(embeddedV4(g[6], g[7]))
  }
  // 6to4 2002::/16 carries the IPv4 address in the next 32 bits.
  if (g[0] === 0x2002) return isPrivateIpv4(embeddedV4(g[1], g[2]))

  if ((g[0] & 0xfe00) === 0xfc00) return true // unique local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true // link-local fe80::/10 (fe80–febf)
  if ((g[0] & 0xffc0) === 0xfec0) return true // site-local fec0::/10 (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true // multicast ff00::/8
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true // documentation 2001:db8::/32
  if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true // discard-only 100::/64
  return false
}

function blockedError(host) {
  const e = new Error(`Blocked request to private or metadata address (${host})`)
  e.code = 'EBLOCKED'
  return e
}

// Drop-in replacement for dns.lookup (http/https/tls `lookup` option).
function guardedLookup(hostname, options, callback) {
  if (typeof options === 'function') {
    callback = options
    options = {}
  }
  if (typeof options === 'number') options = { family: options }
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err)
    if (!addresses.length || addresses.some((a) => isPrivateIp(a.address))) {
      return callback(blockedError(hostname))
    }
    if (options.all) return callback(null, addresses)
    callback(null, addresses[0].address, addresses[0].family)
  })
}

// Literal IP hosts skip `lookup` entirely, so they are checked up front.
function assertHostAllowed(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (net.isIP(host) && isPrivateIp(host)) throw blockedError(host)
}

const REDIRECTS = new Set([301, 302, 303, 307, 308])

// safeFetch(url, { method, timeoutMs, readBody, maxBytes, maxRedirects })
// → { status, url, headersAt, body } where body is a string when readBody is
// set and the response fits in maxBytes, otherwise null.
// The timeout covers the whole exchange, redirects and body included.
function safeFetch(rawUrl, opts = {}) {
  const {
    method = 'GET',
    timeoutMs = 5000,
    readBody = false,
    maxBytes = 1024 * 1024,
    maxRedirects = 5,
  } = opts

  return new Promise((resolve, reject) => {
    let settled = false
    let currentReq = null
    const finish = (fn, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn(value)
    }
    const timer = setTimeout(() => {
      if (currentReq) currentReq.destroy()
      const e = new Error(`Request timed out after ${timeoutMs}ms`)
      e.name = 'AbortError'
      finish(reject, e)
    }, timeoutMs)

    const go = (urlString, verb, hopsLeft) => {
      let u
      try {
        u = new URL(urlString)
        if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`Unsupported protocol ${u.protocol}`)
        assertHostAllowed(u.hostname)
      } catch (e) {
        return finish(reject, e)
      }

      const lib = u.protocol === 'https:' ? https : http
      const req = lib.request(
        u,
        {
          method: verb,
          lookup: guardedLookup,
          headers: { 'User-Agent': 'Setu-Monitor/1.0', Accept: '*/*' },
        },
        (res) => {
          const status = res.statusCode
          if (REDIRECTS.has(status) && res.headers.location) {
            res.resume()
            if (hopsLeft <= 0) return finish(reject, new Error('Too many redirects'))
            let next
            try {
              next = new URL(res.headers.location, u).toString()
            } catch {
              return finish(reject, new Error('Invalid redirect location'))
            }
            const nextVerb = status === 303 || ((status === 301 || status === 302) && verb === 'POST') ? 'GET' : verb
            return go(next, nextVerb, hopsLeft - 1)
          }

          const headersAt = Date.now()
          if (!readBody) {
            res.destroy()
            return finish(resolve, { status, url: u.toString(), headersAt, body: null })
          }

          const chunks = []
          let size = 0
          res.on('data', (chunk) => {
            size += chunk.length
            if (size > maxBytes) {
              res.destroy()
              finish(resolve, { status, url: u.toString(), headersAt, body: null })
              return
            }
            chunks.push(chunk)
          })
          res.on('end', () => finish(resolve, { status, url: u.toString(), headersAt, body: Buffer.concat(chunks).toString('utf8') }))
          res.on('error', (e) => finish(reject, e))
        }
      )
      currentReq = req
      req.on('error', (e) => finish(reject, e))
      req.end()
    }

    go(rawUrl, String(method).toUpperCase(), maxRedirects)
  })
}

module.exports = { isPrivateIp, guardedLookup, assertHostAllowed, safeFetch }
