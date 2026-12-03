// Run with: node --test server/test
// Monitor input validation. These paths reject bad input before touching the
// database, so no connection is needed.

const test = require('node:test')
const assert = require('node:assert/strict')

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://unused'

const monitors = require('../src/services/monitors')

const USER = '00000000-0000-0000-0000-000000000001'
const ID = '00000000-0000-0000-0000-000000000002'

const rejects = async (fn, pattern) => {
  await assert.rejects(fn, (e) => {
    assert.equal(e.status, 400)
    assert.match(e.message, pattern)
    return true
  })
}

test('a non-UUID id is "not found", not a database error', async () => {
  assert.equal(await monitors.update('not-a-uuid', { status: 'paused' }, USER), null)
  assert.equal(await monitors.getById('not-a-uuid', USER), null)
  assert.equal(await monitors.delete('not-a-uuid', USER), null)
})

test('update rejects values the scheduler or prober could not honour', async () => {
  await rejects(() => monitors.update(ID, { intervalSec: 5 }, USER), /intervalSec must be an integer between 10 and 86400/)
  await rejects(() => monitors.update(ID, { intervalSec: 1.5 }, USER), /intervalSec/)
  await rejects(() => monitors.update(ID, { timeoutMs: 100 }, USER), /timeoutMs must be an integer between 500 and 60000/)
  await rejects(() => monitors.update(ID, { retries: 9 }, USER), /retries must be an integer between 0 and 5/)
  await rejects(() => monitors.update(ID, { retries: -1 }, USER), /retries/)
  await rejects(() => monitors.update(ID, { status: 'deleted' }, USER), /status must be "active" or "paused"/)
  await rejects(() => monitors.update(ID, { name: '   ' }, USER), /name must be a non-empty string/)
})

test('update rejects unknown fields instead of silently ignoring them', async () => {
  await rejects(() => monitors.update(ID, { cacheEnabled: true }, USER), /cacheEnabled is not an editable field/)
  await rejects(() => monitors.update(ID, { url: 'https://example.com' }, USER), /url is not an editable field/)
  await rejects(() => monitors.update(ID, {}, USER), /No editable fields provided/)
  await rejects(() => monitors.update(ID, null, USER), /JSON object/)
})

test('inherited Object.prototype keys are not editable fields', async () => {
  // `in` would have accepted these and sent "toString" / "constructor" into
  // the UPDATE statement as column names.
  await rejects(() => monitors.update(ID, { toString: 'x' }, USER), /toString is not an editable field/)
  await rejects(() => monitors.update(ID, { constructor: 'x' }, USER), /constructor is not an editable field/)
  await rejects(() => monitors.update(ID, { hasOwnProperty: 'x' }, USER), /hasOwnProperty is not an editable field/)
})

test('the snake_case aliases are validated under their API names', async () => {
  await rejects(() => monitors.update(ID, { interval_sec: 5 }, USER), /intervalSec must be an integer between 10 and 86400/)
  await rejects(() => monitors.update(ID, { timeout_ms: 1 }, USER), /timeoutMs must be an integer between 500 and 60000/)
})

test('create validates the body before any network or database work', async () => {
  await rejects(() => monitors.create(USER, null), /JSON object/)
  await rejects(() => monitors.create(USER, { url: 'https://example.com' }), /name must be a non-empty string/)
  await rejects(() => monitors.create(USER, { name: 'x', url: 'https://example.com', type: 'ftp' }), /type must be "website" or "api"/)
  await rejects(() => monitors.create(USER, { name: 'x', url: 'https://example.com', method: 'DELETE' }), /Only GET and POST/)
  await rejects(() => monitors.create(USER, { name: 'x', url: 'https://example.com', intervalSec: 2 }), /intervalSec/)
  await rejects(() => monitors.create(USER, { name: 'x', url: 'https://example.com', retries: 6 }), /retries/)
})

test('a URL that is not http(s) is refused without a DNS lookup', async () => {
  await rejects(() => monitors.create(USER, { name: 'x', url: 'ftp://example.com' }), /Only http:\/\/ and https:\/\//)
  await rejects(() => monitors.create(USER, { name: 'x', url: 'not a url' }), /Invalid URL/)
  await rejects(() => monitors.create(USER, { name: 'x' }), /URL is required/)
})
