// Run with: node --test server/test
// Guards the one thing that only breaks on the host: the server is CommonJS,
// and the Vercel runtime refuses require() of an ES module. A single ESM-only
// dependency takes the whole function down at import time with a bare 500,
// while local Node (which allows require(esm)) stays green.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const { builtinModules } = require('module')

const ROOT = path.join(__dirname, '..')

function sourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return entry.name.endsWith('.js') ? [full] : []
  })
}

// A package is ESM-only when it declares "type": "module" and offers no
// CommonJS entry through its "." export.
function esmOnly(manifest) {
  if (manifest.type !== 'module') return false
  const entry = manifest.exports && manifest.exports['.']
  if (typeof entry === 'string') return !entry.endsWith('.cjs')
  if (!entry || typeof entry !== 'object') return true
  const forRequire = entry.require || (entry.node && entry.node.require)
  return !forRequire
}

test('every package required by src/ can be loaded with require()', () => {
  const builtins = new Set(builtinModules)
  const required = new Map()
  for (const file of sourceFiles(path.join(ROOT, 'src'))) {
    const code = fs.readFileSync(file, 'utf8')
    for (const match of code.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      const name = match[1]
      if (name.startsWith('.') || name.startsWith('/') || name.startsWith('node:')) continue
      const pkg = name.startsWith('@') ? name.split('/').slice(0, 2).join('/') : name.split('/')[0]
      if (builtins.has(pkg)) continue
      if (!required.has(pkg)) required.set(pkg, new Set())
      required.get(pkg).add(path.relative(ROOT, file))
    }
  }
  assert.ok(required.size > 0, 'expected src/ to require at least one package')

  for (const [pkg, files] of required) {
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules', pkg, 'package.json'), 'utf8'))
    assert.equal(
      esmOnly(manifest),
      false,
      `${pkg}@${manifest.version} is ESM-only but is required by ${[...files].sort().join(', ')}; use a built-in or a CommonJS package`
    )
  }
})
