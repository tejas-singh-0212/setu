// Incidents — context.md §5.5 (filters, table, inline expand with diagnosis;
// drift rows route to /diff). Incidents are closed by a human once the upstream
// fix lands — Setu only observes and suggests.

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AppLayout, Skeleton, EmptyState, ErrorState, ApiErrorState, describeApiError, Pill } from '../components'
import { get, post } from '../lib/api'
import { formatTime, timeValue } from '../lib/time'

const TYPE_VARIANT = { drift: 'bad', latency: 'warn', error: 'bad', dependency: 'warn' }
// The lifecycle is open → diagnosing → resolved. There is no "recovering" and
// no "failed": Setu never executes a fix, so an incident cannot be in recovery.
const STATUS_VARIANT = { open: 'bad', diagnosing: 'warn', resolved: 'ok' }
const SEVERITY_VARIANT = { high: 'bad', medium: 'warn', low: 'neutral' }
const fmtTime = (iso) =>
  formatTime(iso, '—', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

const EVENT_LABEL = {
  detected: 'Detected',
  diagnosis: 'Diagnosis',
  suggested: 'Fix suggested',
  resolved: 'Marked resolved',
  reopened: 'Reopened',
  note: 'Note',
}

function Timeline({ events }) {
  const sorted = [...events].sort((a, b) => timeValue(a.at) - timeValue(b.at))
  return (
    <ol className="relative border-l-2 border-slate-100 ml-2 space-y-4 py-1">
      {sorted.map((e) => (
        <li key={e.id} className="ml-4 relative">
          <span
            className={`absolute -left-[23px] top-1 w-3 h-3 rounded-full border-2 border-surface ${
              e.kind === 'resolved' ? 'bg-ok'
              : e.kind === 'suggested' ? 'bg-brand'
              : 'bg-slate-400'
            }`}
            aria-hidden="true"
          />
          <p className="text-sm font-semibold text-ink">
            {EVENT_LABEL[e.kind] || e.kind}
            <span className="font-normal text-slate-400"> · {fmtTime(e.at)}</span>
          </p>
          <p className="text-xs text-slate-500">
            {e.kind === 'suggested'
              ? `${e.payload?.count > 1 ? `${e.payload.count} remedies` : 'Remedy'} generated (${e.payload?.source === 'llm' ? 'LLM' : 'rules'}) — not applied`
              : e.kind === 'note' && e.payload?.message
                ? e.payload.message
                : e.actor ? `by ${e.actor === 'system' ? 'Setu' : e.actor}` : ''}
          </p>
        </li>
      ))}
    </ol>
  )
}

function SuggestPanel({ incident, suggestion, onDone }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)

  const suggest = async (force) => {
    setBusy(true)
    setError(null)
    try {
      await post(`/incidents/${incident.id}/suggest`, force ? { force: true } : {})
      // Re-read the row: the remedies just generated are what this panel shows.
      await onDone()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  const top = suggestion?.remedies?.[0]
  return (
    <div className="bg-surface rounded-xl border border-slate-200 p-4">
      <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">Suggested remedies</h4>
      {top ? (
        <>
          <p className="text-sm font-semibold text-ink">{top.title}</p>
          <p className="text-xs text-slate-600 mt-1 leading-relaxed">{top.why}</p>
          <p className="text-xs text-slate-400 mt-2">
            {suggestion.count > 1 ? `Best of ${suggestion.count} · ` : ''}
            {suggestion.source === 'llm' ? 'LLM' : 'Rules'} · suggested only, nothing applied
          </p>
        </>
      ) : (
        <p className="text-sm text-slate-500">No remedies yet for this incident.</p>
      )}
      {error && <p className="text-sm text-bad mt-2" role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2 mt-3">
        <button className="btn-primary text-xs" onClick={() => suggest(Boolean(suggestion))} disabled={busy}>
          {busy ? 'Generating…' : suggestion ? 'Regenerate' : 'Generate 3 remedies'}
        </button>
        <span className="pill-neutral self-center">Advisory only · Setu cannot apply changes</span>
      </div>
    </div>
  )
}

// The first diagnosis is generated in the background, so the detail request
// returns at once with diagnosisPending: true. Poll until it has landed.
const POLL_MS = 2000
const MAX_POLLS = 20 // 40 s — the LLM call itself times out at 15 s

function ExpandedRow({ incidentId, onChanged }) {
  const [detail, setDetail] = useState(null)
  const [error, setError] = useState(null)
  const [actionError, setActionError] = useState(null)
  const [busy, setBusy] = useState(false)
  const [gaveUp, setGaveUp] = useState(false)
  const [round, setRound] = useState(0)

  const load = useCallback(async () => {
    setError(null)
    try {
      const d = await get(`/incidents/${incidentId}`)
      setDetail(d)
      return d
    } catch (e) {
      setError(e)
      return null
    }
  }, [incidentId])

  useEffect(() => { load() }, [load])
  useEffect(() => { setGaveUp(false) }, [incidentId])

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

  // Ask the server for another attempt and start polling again.
  const retryDiagnosis = () => {
    setGaveUp(false)
    setRound((r) => r + 1)
  }

  // After an action: re-read this row (status, events, remedies) and the list
  // behind it (status pill, "suggested" column).
  const refresh = useCallback(async () => {
    await load()
    onChanged()
  }, [load, onChanged])

  if (error) {
    return (
      <div className="px-4 py-4">
        <ErrorState
          title="Could not load this incident"
          description={describeApiError(error).description || 'The server did not answer. Try again.'}
          onRetry={load}
        />
      </div>
    )
  }
  if (!detail) return <div className="px-4 py-4"><Skeleton lines={4} /></div>

  const { incident, events, suggestion } = detail
  const diagnosis = incident.diagnosis

  const toggleStatus = async () => {
    setBusy(true)
    setActionError(null)
    try {
      await post(`/incidents/${incident.id}/${incident.status === 'resolved' ? 'reopen' : 'resolve'}`)
      await refresh()
    } catch (e) {
      setActionError(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="bg-slate-50/70 px-5 py-5 border-b border-slate-100 grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">Timeline</h4>
        {events.length ? <Timeline events={events} /> : <p className="text-sm text-slate-500">No events yet.</p>}
      </div>
      <div className="space-y-4">
        <div className="bg-surface rounded-xl border border-slate-200 p-4">
          <div className="flex items-center justify-between mb-2">
            <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Diagnosis</h4>
            {diagnosis?.llm && <Pill variant="ai">AI · LLM</Pill>}
          </div>
          {diagnosis?.summary ? (
            <>
              <p className="text-sm text-ink leading-relaxed">{diagnosis.summary}</p>
              <p className="text-xs text-slate-500 mt-2">
                Confidence {Math.round((diagnosis.confidence || 0) * 100)}%
                {diagnosis.llm ? ' · LLM narrative' : ' · rules-only'}
              </p>
            </>
          ) : (
            <div className="text-sm text-slate-500" role="status">
              <p>
                {detail.diagnosisPending
                  ? gaveUp
                    ? 'Diagnosis is taking longer than usual.'
                    : 'Diagnosis is being generated…'
                  : 'No diagnosis was recorded.'}
              </p>
              {detail.diagnosisPending && gaveUp && (
                <button className="btn-secondary text-xs mt-2" onClick={retryDiagnosis}>Retry</button>
              )}
            </div>
          )}
        </div>

        <SuggestPanel incident={incident} suggestion={suggestion} onDone={refresh} />

        <div className="bg-surface rounded-xl border border-slate-200 p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="text-sm font-semibold text-ink">
                {incident.status === 'resolved' ? 'Resolved' : 'Still open?'}
              </p>
              <p className="text-xs text-slate-500">
                {incident.status === 'resolved'
                  ? 'Closed by a human once the upstream fix landed.'
                  : 'Mark it resolved once the upstream fix has landed.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Link className="btn-secondary text-xs" to={`/diff/${incident.id}`}>
                Open full view
              </Link>
              <button
                className={incident.status === 'resolved' ? 'btn-secondary text-xs' : 'btn-primary text-xs'}
                onClick={toggleStatus}
                disabled={busy}
              >
                {busy ? 'Saving…' : incident.status === 'resolved' ? 'Reopen' : 'Mark resolved'}
              </button>
            </div>
          </div>
          {actionError && <p className="text-sm text-bad mt-2" role="alert">{actionError}</p>}
        </div>
      </div>
    </div>
  )
}

export default function Incidents() {
  const navigate = useNavigate()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  const [range, setRange] = useState('7d')
  const [type, setType] = useState('all')
  const [status, setStatus] = useState('all')
  const [q, setQ] = useState('')
  const [expanded, setExpanded] = useState(null)
  const [notice, setNotice] = useState(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const qs = new URLSearchParams({ range, type, status })
      if (q.trim()) qs.set('q', q.trim())
      setRows(await get(`/incidents?${qs}`))
    } catch (e) {
      setError(e)
    }
  }, [range, type, status, q])

  useEffect(() => {
    const t = setTimeout(load, q ? 250 : 0)
    return () => clearTimeout(t)
  }, [load, q])

  const grouped = useMemo(() => rows || [], [rows])

  if (error) return <AppLayout dataPage="incidents"><div className="card"><ApiErrorState error={error} onRetry={load} /></div></AppLayout>
  if (!rows) {
    return (
      <AppLayout dataPage="incidents">
        <div className="space-y-4">
          <Skeleton lines={2} width="35%" />
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} type="tableRow" />)}
        </div>
      </AppLayout>
    )
  }

  return (
    <AppLayout dataPage="incidents">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-5">
        <div>
          <h1 className="text-2xl font-bold text-ink">Incidents</h1>
          <p className="text-slate-500 text-sm mt-1">
            {grouped.length} incident{grouped.length === 1 ? '' : 's'} in the selected window
          </p>
        </div>
        <input
          type="search"
          placeholder="Search monitor or cause…"
          aria-label="Search incidents"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          className="input-base rounded-lg border border-slate-300 py-2 px-3 text-sm w-64"
        />
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-4 mb-5">
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Window
          <select className="input-base rounded-lg border border-slate-300 py-1.5 px-2 text-sm" value={range} onChange={(e) => setRange(e.target.value)}>
            <option value="24h">Last 24h</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
            <option value="all">All time</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Type
          <select className="input-base rounded-lg border border-slate-300 py-1.5 px-2 text-sm" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="all">All</option>
            <option value="drift">Drift</option>
            <option value="latency">Latency</option>
            <option value="error">Error</option>
            <option value="dependency">Dependency</option>
          </select>
        </label>
        <label className="flex items-center gap-2 text-sm text-slate-600">
          Status
          <select className="input-base rounded-lg border border-slate-300 py-1.5 px-2 text-sm" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="all">All</option>
            <option value="unresolved">Unresolved</option>
            <option value="open">Open</option>
            <option value="diagnosing">Diagnosing</option>
            <option value="resolved">Resolved</option>
          </select>
        </label>
      </div>

      {notice && (
        <div className="mb-4 banner-ok flex items-center justify-between">
          <span>✓ {notice}</span>
          <button className="font-semibold" onClick={() => setNotice(null)}>Dismiss</button>
        </div>
      )}

      {!grouped.length ? (
        <div className="card">
          <EmptyState
            title="No incidents here"
            description="Nothing matched the current filters — probes are running continuously."
            actionLabel="Back to dashboard"
            onAction={() => navigate('/dashboard')}
          />
        </div>
      ) : (
        <div className="card !p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>TIME</th><th>MONITOR</th><th>TYPE</th><th>SEVERITY</th>
                  <th>PROBABLE CAUSE</th><th>STATUS</th><th>SUGGESTED</th><th>ACTION</th>
                </tr>
              </thead>
              <tbody>
                {grouped.map((inc) => {
                  const isDrift = inc.type === 'drift'
                  const isOpen = expanded === inc.id
                  return (
                    <Fragment key={inc.id}>
                      <tr className={isOpen ? 'bg-slate-50' : ''}>
                        <td className="text-sm text-slate-500 whitespace-nowrap">{fmtTime(inc.openedAt)}</td>
                        <td className="font-semibold text-ink text-sm">{inc.monitorName}</td>
                        <td><Pill variant={TYPE_VARIANT[inc.type] || 'neutral'}>{inc.type}</Pill></td>
                        <td><Pill variant={SEVERITY_VARIANT[inc.severity] || 'neutral'}>{inc.severity}</Pill></td>
                        <td className="text-sm text-slate-600 max-w-[280px]">{inc.probableCause || '—'}</td>
                        <td>
                          <Pill variant={STATUS_VARIANT[inc.status] || 'neutral'}>{inc.status}</Pill>
                        </td>
                        <td className="text-sm text-slate-600">{inc.hasSuggestion ? 'Yes' : '—'}</td>
                        <td>
                          {isDrift ? (
                            <button className="btn-primary text-xs !py-1 !px-3" onClick={() => navigate(`/diff/${inc.id}`)}>
                              Review →
                            </button>
                          ) : (
                            <button
                              className="btn-secondary text-xs !py-1 !px-3"
                              onClick={() => setExpanded(isOpen ? null : inc.id)}
                              aria-expanded={isOpen}
                            >
                              {isOpen ? 'Close' : 'Open →'}
                            </button>
                          )}
                        </td>
                      </tr>
                      {!isDrift && isOpen && (
                        <tr>
                          <td colSpan={8} className="!p-0">
                            <ExpandedRow
                              incidentId={inc.id}
                              onChanged={() => {
                                setNotice('Incident updated.')
                                load()
                              }}
                            />
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </AppLayout>
  )
}
