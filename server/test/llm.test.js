// Run with: node --test server/test
// The Groq client: request shape, JSON-schema mode, and the failure codes the
// callers use to fall back to rules. No network — global.fetch is stubbed.

const test = require('node:test')
const assert = require('node:assert/strict')
const llm = require('../src/services/llm')

const KEY = 'gsk_test_secret_key'
const ENV_KEYS = ['GROQ_API_KEY', 'GROQ_MODEL', 'GROQ_API_URL']
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]))

function setEnv(overrides = {}) {
  for (const k of ENV_KEYS) delete process.env[k]
  Object.assign(process.env, overrides)
}

function jsonRes(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function okRes(content) {
  return jsonRes(200, { choices: [{ message: { content, reasoning: 'hidden chain of thought' } }] })
}

// Records every call and replies from `replies` in order (last one repeats).
function stubFetch(replies) {
  const calls = []
  global.fetch = async (url, opts) => {
    calls.push({ url, opts, body: JSON.parse(opts.body) })
    const reply = replies[Math.min(calls.length - 1, replies.length - 1)]
    if (typeof reply === 'function') return reply()
    return reply
  }
  return calls
}

test.beforeEach(() => setEnv({ GROQ_API_KEY: KEY }))
test.afterEach(() => {
  global.fetch = undefined
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k]
    else process.env[k] = v
  }
})

test('without a key nothing is sent and the caller gets not_configured', async () => {
  setEnv({})
  global.fetch = async () => {
    throw new Error('fetch must not be called')
  }
  assert.equal(llm.isConfigured(), false)
  assert.equal(llm.modelLabel(), null)
  await assert.rejects(llm.chat('s', 'u'), (e) => e.name === 'LlmUnavailable' && e.code === 'not_configured')
})

test('sends the documented Groq request and returns the message content', async () => {
  const calls = stubFetch([okRes('two sentences.')])
  const text = await llm.chat('system text', 'user text', { maxTokens: 600 })
  assert.equal(text, 'two sentences.')

  const [{ url, opts, body }] = calls
  assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions')
  assert.equal(opts.method, 'POST')
  assert.equal(opts.headers.Authorization, `Bearer ${KEY}`)
  assert.equal(opts.headers['Content-Type'], 'application/json')
  assert.equal(body.model, 'openai/gpt-oss-120b')
  assert.deepEqual(body.messages, [
    { role: 'system', content: 'system text' },
    { role: 'user', content: 'user text' },
  ])
  assert.equal(body.max_completion_tokens, 600)
  assert.equal(body.max_tokens, undefined)
  assert.equal(body.temperature, 0.2)
  // Reasoning tokens count toward max_tokens, so keep the effort low.
  assert.equal(body.reasoning_effort, 'low')
  assert.equal(body.response_format, undefined)
})

test('a schema is sent as a strict json_schema response_format', async () => {
  const schema = { name: 'thing', strict: true, schema: { type: 'object' } }
  const calls = stubFetch([okRes('{}')])
  await llm.chat('s', 'u', { schema })
  assert.deepEqual(calls[0].body.response_format, { type: 'json_schema', json_schema: schema })
})

test('a model without strict support gets plain JSON mode and no reasoning_effort', async () => {
  setEnv({ GROQ_API_KEY: KEY, GROQ_MODEL: 'llama-3.3-70b-versatile' })
  const calls = stubFetch([okRes('{}')])
  await llm.chat('s', 'u', { schema: { name: 'thing', strict: true, schema: {} } })
  assert.deepEqual(calls[0].body.response_format, { type: 'json_object' })
  assert.equal(calls[0].body.reasoning_effort, undefined)
  assert.equal(llm.modelLabel(), 'Llama 3.3 70B (Groq)')
})

test('a 400 on the schema is retried once in JSON mode', async () => {
  const calls = stubFetch([jsonRes(400, { error: { message: 'response_format is not supported' } }), okRes('{"ok":true}')])
  const text = await llm.chat('s', 'u', { schema: { name: 'thing', strict: true, schema: {} } })
  assert.equal(text, '{"ok":true}')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].body.response_format.type, 'json_schema')
  assert.equal(calls[1].body.response_format.type, 'json_object')
})

test('the base URL and model can be overridden', async () => {
  setEnv({ GROQ_API_KEY: KEY, GROQ_API_URL: 'http://127.0.0.1:4999/openai/v1/', GROQ_MODEL: 'openai/gpt-oss-20b' })
  const calls = stubFetch([okRes('x')])
  await llm.chat('s', 'u')
  assert.equal(calls[0].url, 'http://127.0.0.1:4999/openai/v1/chat/completions')
  assert.equal(calls[0].body.model, 'openai/gpt-oss-20b')
  assert.equal(llm.modelLabel(), 'GPT-OSS 20B (Groq)')
})

test('HTTP failures become coded LlmUnavailable errors and never leak the key', async () => {
  stubFetch([jsonRes(429, { error: { message: 'rate limit' } })])
  await assert.rejects(llm.chat('s', 'u'), (e) => e.code === 'rate_limited')

  stubFetch([jsonRes(500, { error: { message: 'x'.repeat(500) } })])
  await assert.rejects(llm.chat('s', 'u'), (e) => {
    assert.equal(e.code, 'http_error')
    assert.match(e.message, /^Groq HTTP 500: x{160}$/)
    assert.ok(!e.message.includes(KEY))
    return true
  })

  stubFetch([jsonRes(200, { choices: [{ message: {} }] })])
  await assert.rejects(llm.chat('s', 'u'), (e) => e.code === 'bad_response')

  stubFetch([jsonRes(200, {})])
  await assert.rejects(llm.chat('s', 'u'), (e) => e.code === 'bad_response')
})

test('a timeout and a network error are told apart', async () => {
  stubFetch([() => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))])
  await assert.rejects(llm.chat('s', 'u'), (e) => e.code === 'timeout')

  stubFetch([() => Promise.reject(new Error('ECONNREFUSED 127.0.0.1:443'))])
  await assert.rejects(llm.chat('s', 'u'), (e) => e.code === 'network_error' && /ECONNREFUSED/.test(e.message))
})

test('a reply cut off at the token limit is refused, not shown half-finished', async () => {
  stubFetch([jsonRes(200, { choices: [{ finish_reason: 'length', message: { content: 'The upstream renamed cap' } }] })])
  await assert.rejects(llm.chat('s', 'u'), (e) => e.code === 'bad_response' && /token limit/.test(e.message))

  // A reasoning model that spent the whole budget thinking: empty content.
  stubFetch([jsonRes(200, { choices: [{ finish_reason: 'length', message: { content: '' } }] })])
  await assert.rejects(llm.chat('s', 'u'), (e) => e.code === 'bad_response')
})

test('the deadline covers the body, not only the headers', async () => {
  // Headers arrive at once; the body never does, so the body read only ends
  // when the request's own signal aborts — exactly what fetch does.
  global.fetch = async (url, opts) => ({
    ok: true,
    status: 200,
    json: () => new Promise((_, reject) => {
      opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    }),
  })
  const started = Date.now()
  await assert.rejects(llm.chat('s', 'u', { timeoutMs: 60 }), (e) => e.code === 'timeout')
  assert.ok(Date.now() - started < 1000, 'the call must end at the deadline, not hang on the body')
})

test('a body that is not JSON is a bad response, not a crash', async () => {
  stubFetch([() => ({
    ok: true,
    status: 200,
    json: async () => { throw new SyntaxError('Unexpected token < in JSON at position 0') },
  })])
  await assert.rejects(llm.chat('s', 'u'), (e) => e.code === 'bad_response')

  // …and the same on an error status: the status, not the body, decides.
  stubFetch([() => ({
    ok: false,
    status: 502,
    json: async () => { throw new SyntaxError('Unexpected token < in JSON at position 0') },
  })])
  await assert.rejects(llm.chat('s', 'u'), (e) => e.code === 'http_error' && /^Groq HTTP 502$/.test(e.message))
})

test('chat() needs both messages', async () => {
  global.fetch = async () => {
    throw new Error('fetch must not be called')
  }
  await assert.rejects(llm.chat('', 'u'), (e) => e.code === 'bad_request')
  await assert.rejects(llm.chat('s', null), (e) => e.code === 'bad_request')
})

test('the default model is one Groq still serves on free and developer keys', () => {
  assert.equal(llm.DEFAULT_MODEL, 'openai/gpt-oss-120b')
  assert.equal(llm.DEFAULT_API_URL, 'https://api.groq.com/openai/v1')
  assert.equal(llm.supportsStrictSchema(), true)
  setEnv({ GROQ_API_KEY: KEY, GROQ_MODEL: 'llama-3.3-70b-versatile' })
  assert.equal(llm.supportsStrictSchema(), false)
})
