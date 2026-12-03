// TEMPORARY diagnostic entry point — delete once the boot error is known.
//
// Same wrapper as ../index.js, placed here because Vercel's Express preset
// also prefers ./src/app.js over ./src/index.js.
const express = require('express')

let handler
let bootError = null
try {
  handler = require('./index.js')
  if (typeof handler !== 'function') {
    throw new Error(`index.js exported ${typeof handler}, expected a function`)
  }
} catch (err) {
  bootError = String((err && err.stack) || err)
  handler = express()
  handler.use((req, res) => res.status(200).json({ bootError }))
}

module.exports = handler
