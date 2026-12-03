// Setu seed — pgvector embeddings for the RAG index.
// Run AFTER setup-db.sql:  npm run seed   (from server/)
//
// Idempotent and reconciling: the KNOWLEDGE list below is the source of truth.
// Rows that are no longer in it are deleted and missing ones are inserted, so
// an existing database can never keep stale guidance that contradicts the
// product (the recovery-era wording this file used to ship, for example).

require('dotenv').config({ path: require('path').join(__dirname, '../.env') })
const { pool } = require('../src/lib/db')
const rag = require('../src/services/rag')

const KNOWLEDGE = [
  'Schema drift detection: upstream renames (capital→capital_city), removed fields (flag) and type changes (population number→string) are breaking changes; purely additive fields are backward-compatible and are not drift. Setu records the change and suggests a field mapping or a contract update to the team that owns the upstream.',
  'Latency anomaly rules: latency above the configured threshold (default 1,000ms) for N consecutive probes (default 3) opens a latency incident. The usual suggested fixes are retry with exponential backoff, a longer client timeout, or a lower polling cadence — all advice for the owning team.',
  'Dependency checks: DNS resolution and SSL expiry are polled hourly; certificates expiring within 14 days raise a dependency incident and a renewal recommendation for the owning team.',
  'Setu is read-only on the APIs it monitors: it never executes, applies, verifies or rolls back a fix. Every suggestion is advisory, carries appliesChanges:false, and is addressed to the team that owns the upstream service.',
  'Incident diagnosis pattern: rules first (type-based root cause), then RAG retrieves similar past incidents from pgvector, then the central LLM writes a two-sentence narrative with a confidence score. Any LLM failure falls back to rules.',
  'Error burst rules: three or more 5xx responses within five minutes opens an error incident. The suggested fix is to correlate the window with upstream deploys or config changes and reproduce against a staging endpoint.',
  'Incident lifecycle: open → diagnosing → resolved. A human marks an incident resolved once the upstream fix lands and can reopen it. History reports pending versus resolved incidents and suggested-fix coverage — never a recovery success rate.',
]

async function main() {
  // Drop knowledge rows that are no longer part of the knowledge base.
  const removed = await pool.query(
    `DELETE FROM embedding
     WHERE kind = 'knowledge' AND NOT (content = ANY($1::text[]))
     RETURNING id`,
    [KNOWLEDGE]
  )

  let inserted = 0
  for (const content of KNOWLEDGE) {
    const dup = await pool.query(
      `SELECT id FROM embedding WHERE kind = 'knowledge' AND content = $1 LIMIT 1`,
      [content]
    )
    if (dup.rows.length) continue
    await rag.index('knowledge', null, content)
    inserted++
  }

  const total = await pool.query(`SELECT COUNT(*)::int AS n FROM embedding`)
  console.log(
    `Knowledge base reconciled: ${inserted} added, ${removed.rowCount} removed — ` +
      `RAG index now has ${total.rows[0].n} rows.`
  )
  await pool.end()
}

main().catch((e) => {
  console.error('Seed failed:', e.message)
  process.exit(1)
})
