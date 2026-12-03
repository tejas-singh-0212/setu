// TEMPORARY diagnostic entry point — delete once the boot error is known.
//
// Vercel's Express preset prefers ./index.js over ./src/index.js, so this
// wrapper is what the function loads. It reports an import failure as JSON
// instead of letting the function die with a bare 500.
const express = require('express')

let handler
let bootError = null
try {
  handler = require('./src/index.js')
  if (typeof handler !== 'function') {
    throw new Error(`src/index.js exported ${typeof handler}, expected a function`)
  }
} catch (err) {
  bootError = String((err && err.stack) || err)
  handler = express()
  handler.use((req, res) => res.status(200).json({ bootError }))
}

module.exports = handler
