// Monitors — context.md §5.4 (CRUD actions wired to the real API)

import { useCallback, useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AppLayout, Skeleton, EmptyState, ApiErrorState, Pill, Modal } from '../components'
import { get, patch, del, post } from '../lib/api'
import { formatDate } from '../lib/time'

const fmtInterval = (s) => (s >= 60 ? (s % 60 === 0 ? `${s / 60}m` : `${Math.floor(s / 60)}m ${s % 60}s`) : `${s}s`)
const fmtDate = (iso) => formatDate(iso)

const INTERVALS = [
  { value: 30, label: '30 seconds' },
  { value: 60, label: '60 seconds' },
  { value: 120, label: '2 minutes' },
  { value: 300, label: '5 minutes' },
]

// A monitor's own probe settings. Changes take effect on the next probe —
// there is nothing here that touches the monitored target.
function EditMonitorModal({ monitor, onClose, onSaved }) {
  const [form, setForm] = useState({
    name: monitor.name,
    intervalSec: monitor.intervalSec,
    timeoutMs: monitor.timeoutMs,
    retries: monitor.retries,
  })
  const [error, setError] = useState(null)
  const [saving, setSaving] = useState(false)

  const set = (patch) => setForm((f) => ({ ...f, ...patch }))
  const intervalOptions = INTERVALS.some((i) => i.value === Number(form.intervalSec))
    ? INTERVALS
    : [...INTERVALS, { value: Number(form.intervalSec), label: `${form.intervalSec} seconds` }].sort((a, b) => a.value - b.value)

  const save = async () => {
    setError(null)
    setSaving(true)
    try {
      await patch(`/monitors/${monitor.id}`, {
        name: form.name.trim(),
        intervalSec: Number(form.intervalSec),
        timeoutMs: Number(form.timeoutMs),
        retries: Number(form.retries),
      })
      onSaved()
    } catch (e) {
      setError(e.message)
      setSaving(false)
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Edit ${monitor.name}`}
      footer={
        <>
          <button className="btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button className="btn-primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label htmlFor="edit-name" className="block text-sm font-medium text-slate-600 mb-1.5">Name</label>
          <input id="edit-name" className="input-base w-full !py-2" value={form.name} onChange={(e) => set({ name: e.target.value })} />
        </div>
        <div>
          <label htmlFor="edit-interval" className="block text-sm font-medium text-slate-600 mb-1.5">Probe interval</label>
          <select id="edit-interval" className="input-base w-full !py-2" value={form.intervalSec} onChange={(e) => set({ intervalSec: Number(e.target.value) })}>
            {intervalOptions.map((i) => <option key={i.value} value={i.value}>{i.label}</option>)}
          </select>
          <p className="text-xs text-slate-400 mt-1">Applies from the next probe — no restart needed.</p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="edit-timeout" className="block text-sm font-medium text-slate-600 mb-1.5">Timeout (ms)</label>
            <input id="edit-timeout" type="number" min={500} max={60000} step={500} className="input-base w-full !py-2" value={form.timeoutMs} onChange={(e) => set({ timeoutMs: e.target.value })} />
            <p className="text-xs text-slate-400 mt-1">500 – 60,000</p>
          </div>
          <div>
            <label htmlFor="edit-retries" className="block text-sm font-medium text-slate-600 mb-1.5">Retries</label>
            <input id="edit-retries" type="number" min={0} max={5} step={1} className="input-base w-full !py-2" value={form.retries} onChange={(e) => set({ retries: e.target.value })} />
            <p className="text-xs text-slate-400 mt-1">0 – 5, for timeouts and 5xx</p>
          </div>
        </div>
        {error && <p className="text-sm text-bad" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}

export default function Monitors() {
  const navigate = useNavigate()
  const [monitors, setMonitors] = useState(null)
  const [error, setError] = useState(null)
  const [busy, setBusy] = useState(null) // id of monitor being actioned
  const [toDelete, setToDelete] = useState(null)
  const [toEdit, setToEdit] = useState(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      setMonitors(await get('/monitors'))
    } catch (e) {
      setError(e)
    }
  }, [])

  useEffect(() => { load() }, [load])

  const act = async (id, fn) => {
    setBusy(id)
    try {
      await fn()
      await load()
    } catch (e) {
      alert(e.message)
    } finally {
      setBusy(null)
    }
  }

  if (error) return <AppLayout dataPage="monitors"><div className="card"><ApiErrorState error={error} onRetry={load} /></div></AppLayout>
  if (!monitors) {
    return (
      <AppLayout dataPage="monitors">
        <div className="space-y-4">
          <Skeleton lines={2} width="40%" />
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} type="tableRow" />)}
        </div>
      </AppLayout>
    )
  }

  return (
    <AppLayout dataPage="monitors">
      <div className="flex flex-wrap items-start justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-ink">Monitors</h1>
          <p className="text-slate-500 text-sm mt-1">Registered websites &amp; REST APIs</p>
        </div>
        <button className="btn-primary" onClick={() => navigate('/onboarding')}>+ Add Monitor</button>
      </div>

      {!monitors.length ? (
        <div className="card">
          <EmptyState
            title="No monitors yet"
            description="Add a monitor to start probing uptime, latency, schema and certificates."
            actionLabel="Add Monitor"
            onAction={() => navigate('/onboarding')}
          />
        </div>
      ) : (
        <div className="card !p-0 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="table-base">
              <thead>
                <tr>
                  <th>NAME</th><th>TYPE</th><th>URL</th><th>INTERVAL</th>
                  <th>STATUS</th><th>HEALTH</th><th>CREATED</th><th>ACTIONS</th>
                </tr>
              </thead>
              <tbody>
                {monitors.map((row) => (
                  <tr key={row.id} className={busy === row.id ? 'opacity-60' : ''}>
                    <td className="font-semibold text-ink">{row.name}</td>
                    <td><Pill variant={row.type === 'api' ? 'neutral' : 'ok'}>{row.type.toUpperCase()}</Pill></td>
                    <td className="font-mono text-xs text-slate-500 max-w-[260px] truncate" title={row.url}>{row.url}</td>
                    <td className="text-sm">
                      {fmtInterval(row.intervalSec)}
                      <span className="block text-xs text-slate-400">
                        timeout {row.timeoutMs}ms · retries {row.retries}
                      </span>
                    </td>
                    <td>
                      <Pill variant={row.status === 'active' ? 'ok' : 'neutral'}>
                        {row.status === 'active' ? '● Active' : '● Paused'}
                      </Pill>
                    </td>
                    <td className={`font-semibold ${row.healthScore >= 90 ? 'text-ok' : row.healthScore >= 75 ? 'text-warn' : 'text-bad'}`}>
                      {row.healthScore}%
                    </td>
                    <td className="text-sm text-slate-500">{fmtDate(row.createdAt)}</td>
                    <td>
                      <div className="flex gap-1.5">
                        <button
                          className="btn-secondary text-xs !py-1 !px-2"
                          disabled={busy === row.id}
                          onClick={() => act(row.id, () => patch(`/monitors/${row.id}`, { status: row.status === 'active' ? 'paused' : 'active' }))}
                        >
                          {row.status === 'active' ? 'Pause' : 'Resume'}
                        </button>
                        <button
                          className="btn-secondary text-xs !py-1 !px-2"
                          disabled={busy === row.id}
                          onClick={() => setToEdit(row)}
                        >
                          Edit
                        </button>
                        <button
                          className="btn-secondary text-xs !py-1 !px-2"
                          disabled={busy === row.id}
                          onClick={() => act(row.id, () => post(`/monitors/${row.id}/probe`))}
                          title="Run one probe now"
                        >
                          Probe now
                        </button>
                        <button
                          className="btn-danger text-xs !py-1 !px-2"
                          disabled={busy === row.id}
                          onClick={() => setToDelete(row)}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <footer className="px-5 py-3 border-t border-slate-100 text-right text-sm text-slate-500">
            {monitors.length} of {monitors.length} monitors · {monitors.filter((m) => m.status === 'active').length} probing active
          </footer>
        </div>
      )}

      {toEdit && (
        <EditMonitorModal
          key={toEdit.id}
          monitor={toEdit}
          onClose={() => setToEdit(null)}
          onSaved={async () => {
            setToEdit(null)
            await load()
          }}
        />
      )}

      <Modal
        isOpen={!!toDelete}
        onClose={() => setToDelete(null)}
        title="Delete monitor?"
        footer={
          <>
            <button className="btn-secondary" onClick={() => setToDelete(null)}>Cancel</button>
            <button
              className="btn-danger"
              disabled={busy === toDelete?.id}
              onClick={async () => {
                await act(toDelete.id, () => del(`/monitors/${toDelete.id}`))
                setToDelete(null)
              }}
            >
              Delete
            </button>
          </>
        }
      >
        <p className="text-sm text-slate-600">
          <span className="font-semibold text-ink">{toDelete?.name}</span> and its probes, incidents and
          dependency checks will be removed. This cannot be undone.
        </p>
      </Modal>
    </AppLayout>
  )
}
