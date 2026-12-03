// Maintenance Recommendations — context.md §5.9 (LLM + RAG cards, Dismiss).
// Cards describe upkeep the owning team could do. There is no "apply": Setu has
// no access to the upstream codebase, so the only actions are acknowledge/dismiss.

import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AppLayout, Skeleton, EmptyState, ErrorState, Pill } from '../components'
import { get, post } from '../lib/api'
import { formatDate } from '../lib/time'

const SOURCE_LABEL = { telemetry: 'Telemetry', rag: 'RAG knowledge', dependency: 'Dependencies', llm: 'LLM review' }

const fmtInterval = (sec) =>
  sec >= 60 ? (sec % 60 === 0 ? `${sec / 60} min` : `${Math.floor(sec / 60)} min ${sec % 60}s`) : `${sec}s`

function actionLabel(action) {
  switch (action?.kind) {
    case 'retry': return `Set probe retries → ${action.retries ?? 2} (exponential backoff)`
    case 'timeout': return `Set probe timeout → ${action.timeoutMs ?? 10000}ms`
    case 'transform': return `Remap fields · ${action.fix || 'schema remap'}`
    case 'interval': return `Set probe interval → ${fmtInterval(action.intervalSec ?? 120)}`
    case 'ssl_renew': return 'Create certificate renewal reminder'
    default: return 'Review'
  }
}

export default function Recommendations() {
  const navigate = useNavigate()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState(null)
  const [llm, setLlm] = useState(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const [recs, status] = await Promise.all([
        get('/recommendations'),
        get('/llm/status').catch(() => null),
      ])
      setRows(recs)
      setLlm(status)
    } catch (e) {
      setError(e)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const acknowledge = async (rec) => {
    try {
      await post(`/recommendations/${rec.id}/acknowledge`)
      setRows((rs) => rs.map((r) => (r.id === rec.id ? { ...r, status: 'acknowledged' } : r)))
    } catch (e) {
      alert(e.message)
    }
  }

  const dismiss = async (rec) => {
    try {
      await post(`/recommendations/${rec.id}/dismiss`)
      setRows((rs) => rs.map((r) => (r.id === rec.id ? { ...r, status: 'dismissed' } : r)))
    } catch (e) {
      alert(e.message)
    }
  }

  if (error) return <AppLayout dataPage="recommendations"><div className="card"><ErrorState onRetry={load} /></div></AppLayout>
  if (!rows) {
    return (
      <AppLayout dataPage="recommendations">
        <div className="space-y-4">
          <Skeleton lines={2} width="45%" />
          {[0, 1, 2].map((i) => <Skeleton key={i} type="card" />)}
        </div>
      </AppLayout>
    )
  }

  const open = rows.filter((r) => r.status === 'open')
  const closed = rows.filter((r) => r.status !== 'open')

  return (
    <AppLayout dataPage="recommendations">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-ink">Maintenance Recommendations</h1>
            {llm?.configured && <Pill variant="ai">LLM + RAG</Pill>}
          </div>
          <p className="text-slate-500 text-sm mt-1">Generated from telemetry, incidents and RAG knowledge base</p>
        </div>
      </div>

      {!open.length ? (
        <div className="card">
          <EmptyState
            title="No open recommendations"
            description="Setu reviews telemetry and incidents continuously — check back after the next run."
            actionLabel="View incidents"
            onAction={() => navigate('/incidents')}
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {open.map((rec) => (
            <article key={rec.id} className="card flex flex-col">
              <div className="flex items-start justify-between gap-3 mb-3">
                <div className="flex gap-2 flex-wrap">
                  {/* The source, not a blanket "LLM + RAG": cards are derived from
                      the account's own telemetry, incidents and dependency checks. */}
                  <Pill variant="neutral">{SOURCE_LABEL[rec.source] || rec.source}</Pill>
                </div>
                <span className="text-xs text-slate-400 whitespace-nowrap">
                  {formatDate(rec.createdAt)}
                </span>
              </div>

              <h2 className="font-bold text-ink leading-snug">{rec.title}</h2>

              <div className="mt-3 rounded-lg bg-slate-50 border border-slate-100 px-3.5 py-2.5">
                <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1">Why</p>
                <p className="text-sm text-slate-600">{rec.why}</p>
              </div>

              <p className="text-sm text-ink mt-3">
                <span className="text-slate-500">Suggested: </span>
                <span className="font-mono text-xs">{actionLabel(rec.action)}</span>
              </p>
              <p className="text-xs text-slate-400 mt-1">Advice only — nothing here changes your API.</p>

              <div className="flex gap-2 mt-auto pt-4">
                <button className="btn-primary text-sm" onClick={() => acknowledge(rec)}>Mark as read</button>
                <button className="btn-secondary text-sm" onClick={() => dismiss(rec)}>Dismiss</button>
              </div>
            </article>
          ))}
        </div>
      )}

      {closed.length > 0 && (
        <section className="mt-8">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-400 mb-3">Recently handled</h2>
          <div className="card !py-4">
            <ul className="divide-y divide-slate-100">
              {closed.map((rec) => (
                <li key={rec.id} className="py-2.5 flex items-center justify-between gap-3">
                  <span className="text-sm text-slate-600 truncate">{rec.title}</span>
                  <Pill variant={rec.status === 'acknowledged' ? 'ok' : 'neutral'}>{rec.status}</Pill>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      <footer className="mt-8 text-sm text-slate-500">
        Cards are derived from your own monitors, incidents and dependency checks · {rows.length} item{rows.length === 1 ? '' : 's'}
      </footer>

    </AppLayout>
  )
}
