// Incident diagnosis — context.md §5.6, revised.
//
// Setu monitors an API it does not own: it can see the response contract but it
// cannot read or modify the upstream codebase. So this page shows three
// suggested remedies and nothing else. There is no approve button, no
// execution, no post-check and no rollback — those implied powers Setu does
// not have.

import { useCallback, useEffect, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { AppLayout, Skeleton, ApiErrorState, EmptyState, Pill } from '../components'
import { get, post } from '../lib/api'
import { formatTime } from '../lib/time'

// ---------- helpers ----------

function fieldsOf(schema) {
  if (!schema?.schema_json) return {}
  const f = schema.schema_json.fields
  if (Array.isArray(f)) {
    const out = {}
    f.forEach((n) => { out[n] = 'any' })
    return out
  }
  return f && typeof f === 'object' ? f : {}
}

// Row model for the side-by-side table.
// When the server recorded its own classification (drift.changes — the list
// that opened the incident) that is the authority, so the table can never
// disagree with the diagnosis. The name-similarity pairing below is only a
// fallback for older incidents that were stored without a change list.
function buildRows(expectedSchema, detectedSchema, changes) {
  const exp = fieldsOf(expectedSchema)
  const det = fieldsOf(detectedSchema)
  const expNames = Object.keys(exp)
  const detNames = Object.keys(det)

  if (Array.isArray(changes) && changes.length) {
    const renamedTo = {} // expectedName → detectedName
    for (const c of changes) {
      if (c?.changeType === 'renamed' && c.field && c.to) renamedTo[c.field] = c.to
    }
    const rows = []
    for (const n of expNames) {
      if (n in det) {
        const changed = exp[n] !== 'any' && det[n] !== 'any' && exp[n] !== det[n]
        rows.push({ name: n, expType: exp[n], detType: det[n], change: changed ? 'type_changed' : 'same' })
      } else if (renamedTo[n] && renamedTo[n] in det) {
        const target = renamedTo[n]
        rows.push({ name: n, expType: exp[n], detType: det[target], change: 'renamed', paired: target })
      } else {
        rows.push({ name: n, expType: exp[n], detType: null, change: 'removed' })
      }
    }
    const paired = new Set(Object.values(renamedTo))
    for (const n of detNames) {
      if (n in exp || paired.has(n)) continue
      rows.push({ name: n, expType: null, detType: det[n], change: 'added' })
    }
    return rows
  }

  const removed = expNames.filter((n) => !(n in det))
  const added = detNames.filter((n) => !(n in exp))

  const renameOf = {} // detectedName → expectedName
  const used = new Set()
  for (const a of added) {
    const hit = removed.find((r) => !used.has(r) && (a.startsWith(r) || a.includes(r)))
    if (hit) {
      renameOf[a] = hit
      used.add(hit)
    }
  }

  const rows = []
  for (const n of expNames) {
    if (n in det) {
      const changed = exp[n] !== 'any' && det[n] !== 'any' && exp[n] !== det[n]
      rows.push({ name: n, expType: exp[n], detType: det[n], change: changed ? 'type_changed' : 'same' })
    } else if (used.has(n)) {
      const target = Object.keys(renameOf).find((k) => renameOf[k] === n)
      rows.push({ name: n, expType: exp[n], detType: det[target], change: 'renamed', paired: target })
    } else {
      rows.push({ name: n, expType: exp[n], detType: null, change: 'removed' })
    }
  }
  for (const n of detNames) {
    if (n in exp || n in renameOf) continue
    rows.push({ name: n, expType: null, detType: det[n], change: 'added' })
  }
  return rows
}

const CHANGE_PILL = {
  same: null,
  removed: { variant: 'bad', label: 'removed' },
  renamed: { variant: 'warn' },
  type_changed: { variant: 'warn', label: 'type changed' },
  added: { variant: 'ok', label: 'added' },
}

const KIND_LABEL = {
  field_mapping: 'Field mapping',
  schema_update: 'Contract update',
  retry: 'Retry with backoff',
  timeout: 'Timeout',
  interval: 'Polling interval',
  manual: 'Manual investigation',
}

// Why the cards come from the rules engine instead of the model.
const FALLBACK_NOTE = {
  not_configured: 'No LLM key is configured on the server, so these come from the built-in rules.',
  rate_limited: 'The LLM rate limit was reached, so these come from the built-in rules.',
  timeout: 'The LLM did not answer in time, so these come from the built-in rules.',
  invalid_output: 'The LLM reply did not pass validation, so these come from the built-in rules.',
}
const fallbackNote = (reason) =>
  FALLBACK_NOTE[reason] || 'The LLM was unavailable, so these come from the built-in rules.'

function RemedyCard({ remedy }) {
  const best = remedy.rank === 1
  return (
    <article className={`card flex flex-col ${best ? '!border-brand/40' : ''}`}>
      <div className="flex items-center justify-between gap-2 mb-3">
        <span className={best ? 'pill-ai' : 'pill-neutral'}>{best ? '1 · Best fit' : remedy.rank}</span>
        <Pill variant="neutral">{KIND_LABEL[remedy.kind] || remedy.kind}</Pill>
      </div>

      <h3 className="text-base font-semibold text-ink leading-snug">{remedy.title}</h3>

      <div className="mt-3 rounded-lg bg-slate-50 border border-slate-100 px-3.5 py-2.5">
        <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Why it fits</p>
        <p className="text-sm text-slate-600">{remedy.why}</p>
      </div>

      {remedy.mappings?.length > 0 && (
        <div className="mt-3">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Field mappings</p>
          <ul className="space-y-1">
            {remedy.mappings.map((m) => (
              <li key={`${m.source_path}-${m.target_path}`} className="font-mono text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded px-2 py-1">
                {m.source_path} → {m.target_path} ({m.operation})
              </li>
            ))}
          </ul>
        </div>
      )}

      {remedy.steps?.length > 0 && (
        <div className="mt-3">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Steps</p>
          <ol className="list-decimal list-inside space-y-1 text-sm text-slate-600">
            {remedy.steps.map((step, i) => <li key={i}>{step}</li>)}
          </ol>
        </div>
      )}

      {remedy.tradeoff && (
        <p className="text-xs text-slate-500 mt-3">
          <span className="font-semibold text-slate-600">Trade-off: </span>{remedy.tradeoff}
        </p>
      )}

      <div className="mt-auto pt-4 flex flex-wrap items-center gap-2 text-xs text-slate-500">
        {remedy.confidence != null
          ? <span className="pill-neutral">Confidence {Math.round(remedy.confidence * 100)}%</span>
          : <span className="pill-neutral">Rules-based</span>}
      </div>
    </article>
  )
}

// ---------- page ----------
const POLL_MS = 2000
const MAX_POLLS = 20 // 40 s — the LLM call itself times out at 15 s

export default function IncidentDiagnosis() {
  const navigate = useNavigate()
  const { id } = useParams()
  const [detail, setDetail] = useState(null)
  const [error, setError] = useState(null)
  const [noDrift, setNoDrift] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState(null)
  const [gaveUp, setGaveUp] = useState(false)
  const [round, setRound] = useState(0)

  const load = useCallback(async () => {
    setError(null)
    setNoDrift(false)
    try {
      let incidentId = id
      if (!incidentId) {
        const list = await get('/incidents?type=drift&status=open&range=all')
        if (!list.length) {
          const any = await get('/incidents?type=drift&range=all')
          incidentId = any[0]?.id
        } else {
          incidentId = list[0].id
        }
        if (!incidentId) {
          // Not a failure: this account has no schema drift to review.
          setNoDrift(true)
          return null
        }
      }
      const d = await get(`/incidents/${incidentId}`)
      setDetail(d)
      return d
    } catch (e) {
      setError(e)
      return null
    }
  }, [id])

  useEffect(() => { load() }, [load])

  // The first diagnosis is generated in the background, so the detail request
  // returns at once with diagnosisPending: true. Poll until it has landed.
  useEffect(() => {
    if (!detail?.diagnosisPending) return undefined
    let cancelled = false
    let timer
    let tries = 0
    const tick = async () => {
      const d = await load()
      if (cancelled) return
      tries += 1
      if (!d?.diagnosisPending) return
      if (tries < MAX_POLLS) timer = setTimeout(tick, POLL_MS)
      else setGaveUp(true) // stop asking; the user can retry
    }
    timer = setTimeout(tick, POLL_MS)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [detail?.diagnosisPending, load, round])

  useEffect(() => { setGaveUp(false) }, [id])

  // Ask the server for another attempt and start polling again.
  const retryDiagnosis = () => {
    setGaveUp(false)
    setRound((r) => r + 1)
  }

  // Generate (or regenerate) the three remedies. One LLM call, stored on the
  // incident; nothing is applied.
  const suggest = async (force) => {
    setBusy(true)
    setNotice(null)
    try {
      const res = await post(`/incidents/${detail.incident.id}/suggest`, force ? { force: true } : {})
      await load()
      const n = res?.suggestion?.count
      setNotice(n ? `${n} remedies generated.` : 'Remedies generated.')
    } catch (e) {
      setNotice(e.message)
    } finally {
      setBusy(false)
    }
  }

  const resolve = async () => {
    setBusy(true)
    try {
      await post(`/incidents/${detail.incident.id}/resolve`)
      await load()
      setNotice('Incident marked resolved.')
    } catch (e) {
      setNotice(e.message)
    } finally {
      setBusy(false)
    }
  }

  const reopen = async () => {
    setBusy(true)
    try {
      await post(`/incidents/${detail.incident.id}/reopen`)
      await load()
      setNotice('Incident reopened.')
    } catch (e) {
      setNotice(e.message)
    } finally {
      setBusy(false)
    }
  }

  if (noDrift) {
    return (
      <AppLayout dataPage="diff">
        <div className="card">
          <EmptyState
            title="No schema drift to review"
            description="Every monitored API still matches its expected contract."
            actionLabel="Back to Incidents"
            onAction={() => navigate('/incidents')}
          />
        </div>
      </AppLayout>
    )
  }

  if (error) {
    return (
      <AppLayout dataPage="diff">
        <div className="card text-center">
          <ApiErrorState error={error} onRetry={load} />
          <button className="btn-secondary mt-2" onClick={() => navigate('/incidents')}>Back to Incidents</button>
        </div>
      </AppLayout>
    )
  }

  if (!detail) {
    return (
      <AppLayout dataPage="diff">
        <div className="space-y-4">
          <Skeleton lines={2} width="40%" />
          <Skeleton type="card" />
        </div>
      </AppLayout>
    )
  }

  const { incident, monitor, drift, suggestion } = detail
  const diagnosis = incident.diagnosis
  const rows = drift ? buildRows(drift.expected, drift.detected, drift.changes) : []
  const isResolved = incident.status === 'resolved'
  const hasVersions = Boolean(drift?.expected)

  return (
    <AppLayout dataPage="diff">
      {/* Scope banner — the honest version of the old guardrail */}
      <div className="rounded-xl border border-brand/30 bg-brand/5 px-5 py-3.5 mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm text-ink">
          <span className="text-brand font-bold" aria-hidden="true">🛡</span>
          <span>
            <strong>Read-only:</strong> Setu does not own this API. It detects the change and
            suggests remedies — the fix itself has to be made in the upstream codebase.
          </span>
        </div>
        <button className="btn-secondary text-xs" onClick={() => navigate('/incidents')}>← Incidents</button>
      </div>

      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Pill variant={isResolved ? 'ok' : 'warn'}>{incident.status}</Pill>
            <Pill variant="neutral">{incident.type}</Pill>
            <Pill variant={incident.severity === 'high' ? 'bad' : 'warn'}>{incident.severity}</Pill>
          </div>
          <h1 className="text-2xl font-bold text-ink">{incident.title}</h1>
          <p className="text-sm text-slate-500 mt-1">
            {monitor?.name} · <span className="font-mono text-xs">{monitor?.url}</span>
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Opened {formatTime(incident.openedAt)}
            {incident.closedAt ? ` · Closed ${formatTime(incident.closedAt)}` : ''}
          </p>
        </div>
        <div className="flex gap-2">
          {isResolved ? (
            <button className="btn-secondary text-sm" onClick={reopen} disabled={busy}>Reopen incident</button>
          ) : (
            <button className="btn-primary text-sm" onClick={resolve} disabled={busy}>Mark resolved</button>
          )}
        </div>
      </div>

      {notice && <p className="text-sm text-brand mb-4" role="status">{notice}</p>}

      <div className={hasVersions ? 'grid grid-cols-1 lg:grid-cols-[1.35fr_1fr] gap-5' : 'block'}>
        <div className="space-y-5">
          {/* Contract diff */}
          {drift && (
            <section className="card">
              <div className="flex items-center justify-between mb-3">
                <h2 className="font-bold text-ink">Contract change</h2>
                {drift.change && (
                  <span className="text-xs text-slate-500">
                    {drift.change.changeType} · detected {formatTime(drift.change.detectedAt)}
                  </span>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs uppercase tracking-wider text-slate-500">
                      <th className="py-2 pr-3">Field</th>
                      <th className="py-2 pr-3">Expected</th>
                      <th className="py-2 pr-3">Observed</th>
                      <th className="py-2">Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => {
                      const pill = CHANGE_PILL[r.change]
                      return (
                        <tr key={`${r.name}-${r.change}`} className="border-t border-slate-100">
                          <td className="py-2 pr-3 font-mono text-xs">
                            {r.name}
                            {r.paired ? <span className="text-slate-400"> ← {r.paired}</span> : null}
                          </td>
                          <td className="py-2 pr-3 text-slate-600">{r.expType || '—'}</td>
                          <td className="py-2 pr-3 text-slate-600">{r.detType || '—'}</td>
                          <td className="py-2">
                            {pill ? <Pill variant={pill.variant}>{pill.label || r.change}</Pill> : <span className="text-slate-400">unchanged</span>}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Diagnosis */}
          <section className="card">
            <div className="flex items-center justify-between mb-2">
              <h2 className="font-bold text-ink">Probable Root Cause</h2>
              <Pill variant={diagnosis?.llm ? 'ai' : 'neutral'}>{diagnosis?.llm ? 'AI · LLM' : 'Rules'}</Pill>
            </div>
            <p className="text-sm text-ink leading-relaxed">
              {diagnosis?.summary
                || (detail.diagnosisPending
                  ? gaveUp ? 'Diagnosis is taking longer than usual.' : 'Diagnosis is being generated…'
                  : incident.probableCause || 'No diagnosis was recorded.')}
            </p>
            {detail.diagnosisPending && gaveUp && (
              <button className="btn-secondary text-xs mt-3" onClick={retryDiagnosis}>Retry</button>
            )}
            <div className="flex flex-wrap gap-2 mt-3">
              <span className="pill-neutral">
                Confidence {diagnosis ? `${Math.round((diagnosis.confidence || 0) * 100)}%` : '—'}
              </span>
              {diagnosis && !diagnosis.llm && <span className="pill-neutral">rules-only</span>}
            </div>
          </section>
        </div>

        {hasVersions && (
          <div className="space-y-5 mt-5 lg:mt-0">
            {/* Contract versions (read-only) */}
            <section className="card">
              <h2 className="font-bold text-ink mb-2">Contract versions</h2>
              <p className="text-xs text-slate-500 mb-3">Reference only — Setu does not switch or roll these back.</p>
              <div className="space-y-2 text-sm">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs">{drift.expected.version || 'expected'}</span>
                  <Pill variant="ok">expected</Pill>
                </div>
                <div className="flex items-center justify-between">
                  <span className="font-mono text-xs">{drift.detected?.version || 'detected'}</span>
                  <Pill variant="warn">detected</Pill>
                </div>
              </div>
              <button className="btn-secondary w-full mt-3 text-xs" onClick={() => navigate('/history')}>
                Open history →
              </button>
            </section>
          </div>
        )}
      </div>

      {/* Suggested remedies — three options for the owning team, advice only */}
      <section className="card mt-5">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-1">
          <div>
            <h2 className="font-bold text-ink">Suggested remedies</h2>
            <p className="text-xs text-slate-500 mt-1">
              Three options for the team that owns the upstream, best first. Setu cannot apply any of them.
            </p>
          </div>
          {suggestion && (
            <div className="flex items-center gap-2">
              <Pill variant={suggestion.source === 'llm' ? 'ai' : 'neutral'}>
                {suggestion.source === 'llm' ? 'LLM' : 'Rules'}
              </Pill>
              <button className="btn-secondary text-xs" onClick={() => suggest(true)} disabled={busy}>
                {busy ? 'Regenerating…' : 'Regenerate'}
              </button>
            </div>
          )}
        </div>

        {suggestion && suggestion.source === 'rules' && (
          <p className="text-xs text-slate-600 rounded-lg border border-warn/30 bg-warn/5 px-3 py-2 mt-3" role="status">
            {fallbackNote(suggestion.fallbackReason)}
          </p>
        )}
        {suggestion?.legacy && (
          <p className="text-xs text-slate-600 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 mt-3" role="status">
            This incident still carries a single suggestion from an earlier run. Regenerate to get three remedies.
          </p>
        )}

        {!suggestion ? (
          <button className="btn-primary mt-4" onClick={() => suggest(false)} disabled={busy}>
            {busy ? 'Generating…' : 'Generate 3 remedies'}
          </button>
        ) : (
          <>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mt-4">
              {suggestion.remedies.map((r) => <RemedyCard key={r.rank} remedy={r} />)}
            </div>
            <p className="text-xs text-slate-400 mt-4 border-t border-slate-100 pt-3">
              Suggested only — Setu cannot read or modify the upstream codebase.
              {suggestion.model ? ` Generated by ${suggestion.model}.` : ''}
              {suggestion.generatedAt ? ` ${formatTime(suggestion.generatedAt)}` : ''}
            </p>
          </>
        )}
      </section>
    </AppLayout>
  )
}
