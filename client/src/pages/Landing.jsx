// Landing — the public website at "/" (no shell, no auth).
// Black / cream / signal-red look from the pitch deck. Styles live in styles/landing.css,
// scoped under .setu-site so they never touch the app's Tailwind screens.

import { useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowLeft, ArrowRight, Menu, X } from 'lucide-react'
import { Sunburst, GoogleIcon, GitHubIcon } from '../components/Brand'
import { useDarkPage } from '../lib/useDarkPage'
import '../styles/landing.css'

// ---------------------------------------------------------------- content

const NAV = [
  ['#how', 'How it works'],
  ['#product', 'Product'],
  ['#features', 'Features'],
  ['#compare', 'Compare'],
  ['#security', 'Security'],
]

const MARQUEE = ['5XX BURSTS', 'SLOW RESPONSES', 'EXPIRED SSL', 'DNS FAILURES', 'SCHEMA DRIFT', 'RATE LIMITS']

const STEPS = [
  { label: 'Monitor', desc: 'Scheduled probes check every website and REST API you add.', facts: ['Websites and REST APIs', 'Status, latency, DNS, SSL and response schema', 'On the probe interval you choose'] },
  { label: 'Detect', desc: 'Problems become incidents the moment they start, not when users complain.', facts: ['3+ 5xx in five minutes → error burst', 'Consecutive slow probes → latency streak', 'Breaking schema change → drift'] },
  { label: 'Diagnose', desc: 'Rules pin down the probable root cause; an LLM explains it in plain language.', facts: ['Rules first, instant', 'Confidence score on every diagnosis', 'No LLM key? Rules still answer'] },
  { label: 'Suggest', desc: 'A precise, ready-to-apply fix with the evidence behind it. Your systems stay untouched.', facts: ['Timeout, retries, caching', 'Field mapping, certificate renewal, rate-limit backoff', 'Evidence attached to every fix'] },
]

// Example data for the product preview — clearly labelled on the page.
const INCIDENTS = [
  { name: 'Checkout API', type: 'Latency', summary: '5 slow probes in a row · p99 4.6 s', cause: 'Upstream responses have exceeded 4 s for five probes in a row; the 3 s timeout is too tight for this API.', conf: 82, fix: 'Raise timeout 3000 → 6000 ms and add 2 retries.', evidence: '5 consecutive probes > 4 s · p99 4.6 s' },
  { name: 'Users API', type: 'Schema drift', summary: 'user.name → user.full_name', cause: 'The upstream API renamed user.name to user.full_name. Clients that read user.name now get nothing back.', conf: 90, fix: 'Map user.full_name back to user.name.', evidence: 'user.name removed and a similar user.full_name added in the same response' },
  { name: 'shop.example.com', type: 'SSL', summary: 'Certificate expires in 9 days', cause: 'The TLS certificate expires in 9 days and no renewal has happened yet.', conf: 95, fix: 'Renew the certificate now and check that auto-renewal is running.', evidence: 'Hourly certificate check · 9 days left' },
]

const WATCH = [
  { big: '0–100', title: 'Health score', desc: 'One composite score per monitor, updated on every probe.' },
  { big: '3+', title: 'Error bursts', desc: 'Three or more 5xx responses within five minutes opens an incident.', hot: true },
  { big: 'N×', title: 'Latency streaks', desc: 'Consecutive slow probes trigger an alert. You set N.' },
  { big: '14d', title: 'SSL expiry', desc: 'Hourly certificate checks warn you two weeks ahead.' },
  { big: 'DNS', title: 'DNS health', desc: 'Resolution is checked before every probe and every hour.' },
  { big: '429', title: 'Rate limits', desc: 'Upstream throttling is caught and flagged as a dependency issue.' },
  { big: 'p99', title: 'Telemetry', desc: 'Latency percentiles, SLA breaches and the slowest calls.' },
  { big: 'MTTR', title: 'History & reports', desc: 'Every incident and suggestion on record, with time to resolve.' },
]

const DRIFT = [
  { name: 'Added', tag: 'Ignored', pos: 8, example: 'new fields only', text: 'Adding fields is backward-compatible, so Setu never raises it as drift.' },
  { name: 'Type changed', tag: 'Breaking', pos: 46, example: 'tags: string → array', text: 'Clients expecting the old type will crash or misread the value.' },
  { name: 'Renamed', tag: 'Breaking', pos: 70, example: 'user.name → user.full_name', text: 'A removed field paired with a similar new one is flagged as one rename, not two alerts.' },
  { name: 'Removed', tag: 'Critical', pos: 94, example: 'price → (missing)', text: 'The field is gone. Every client that reads it is now broken.', hot: true },
]

const NIGHTS = {
  without: [
    ['02:14', 'The rename ships. Clients start breaking quietly.'],
    ['07:50', 'First user complaint.'],
    ['09:30', 'A developer starts digging through logs.'],
    ['11:40', 'Root cause found. Fix written by hand.'],
  ],
  with: [
    ['02:14', 'The rename ships.'],
    ['02:15', 'The next probe catches the drift. Incident opened, diagnosis written.'],
    ['02:16', 'Suggested fix: map user.full_name back to user.name.'],
  ],
}

// ● yes · ○ partly · — no   (vs. the typical tool in each category)
const COMPARE = [
  ['Uptime & latency checks', '●', '●', '○'],
  ['SSL & DNS expiry warnings', '●', '○', '—'],
  ['API schema drift detection', '—', '—', '—'],
  ['Probable root cause', '—', '○', '○'],
  ['Plain-language explanation', '—', '○', '—'],
  ['The exact fix, suggested', '—', '—', '—'],
  ['No agents, no code changes', '●', '—', '○'],
]

const SECURITY = [
  ['SSRF guard', 'Every redirect hop and resolved IP is checked; private and metadata addresses are refused.'],
  ['Isolation', 'Every query is scoped to the signed-in user.'],
  ['Sessions', 'Stored server-side in Postgres, behind Google or GitHub OAuth.'],
  ['Secrets', 'Only in .env, never returned by the API.'],
]

const pad = (n) => String(n).padStart(2, '0')

// ---------------------------------------------------------------- sections

function Header() {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  return (
    <header className="sx-header">
      <nav className="sx-wrap sx-nav" aria-label="Main">
        <a href="#top" className="sx-logo" onClick={close}>SETU<span className="sx-red">.</span></a>
        <div className="sx-navlinks">
          {NAV.map(([href, label]) => <a key={href} className="sx-navlink" href={href}>{label}</a>)}
        </div>
        <div className="sx-nav-actions">
          <Link className="sx-btn sx-btn-line sx-btn-sm" to="/login">Sign in</Link>
          <Link className="sx-btn sx-btn-red sx-btn-sm" to="/login">Start monitoring</Link>
        </div>
        <button
          type="button"
          className="sx-icon sx-menu-btn"
          aria-label={open ? 'Close menu' : 'Open menu'}
          aria-expanded={open}
          aria-controls="sx-mobile-menu"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <X size={22} aria-hidden="true" /> : <Menu size={22} aria-hidden="true" />}
        </button>
        <div id="sx-mobile-menu" className={`sx-mobile-menu${open ? ' is-open' : ''}`}>
          {NAV.map(([href, label]) => <a key={href} className="sx-navlink" href={href} onClick={close}>{label}</a>)}
          <Link className="sx-btn sx-btn-line" to="/login" onClick={close}>Sign in</Link>
          <Link className="sx-btn sx-btn-red" to="/login" onClick={close}>Start monitoring</Link>
        </div>
      </nav>
    </header>
  )
}

function Hero() {
  return (
    <section id="top" className="sx-wrap sx-hero">
      <div className="sx-hero-copy">
        <div className="sx-stack" style={{ gap: 10 }}>
          <div className="sx-mono sx-red">Setu · (n.) a bridge</div>
          <div className="sx-mono" style={{ fontSize: 16 }} role="text" aria-label="Smart Endpoint Troubleshooting Unit">
            <b className="sx-red">S</b>mart <b className="sx-red">E</b>ndpoint <b className="sx-red">T</b>roubleshooting <b className="sx-red">U</b>nit
          </div>
        </div>
        <h1>
          Monitoring tells you <span className="sx-ghost">that.</span><br />
          Setu tells you <span className="sx-red" style={{ fontWeight: 700 }}>how.</span>
        </h1>
        <p className="sx-hero-lead">
          Setu watches every website and REST API you depend on, catches failures and schema drift the moment they
          start, and hands you the exact fix — without touching your code.
        </p>
        <div className="sx-row">
          <Link className="sx-btn sx-btn-red" to="/login">Start monitoring free <ArrowRight size={18} aria-hidden="true" /></Link>
          <a className="sx-btn sx-btn-line" href="#product">See a real suggestion</a>
        </div>
        <div className="sx-mono sx-muted-2" style={{ display: 'flex', flexWrap: 'wrap', gap: '10px 22px' }}>
          <span>No agents</span><span aria-hidden="true">·</span><span>No code changes</span><span aria-hidden="true">·</span><span>Google / GitHub sign-in</span>
        </div>
      </div>
      <div className="sx-hero-art">
        <div className="sx-checker sx-art-box" aria-hidden="true"><Sunburst /></div>
      </div>
    </section>
  )
}

function Marquee() {
  const items = [...MARQUEE, ...MARQUEE]
  return (
    <div className="sx-marquee" aria-hidden="true">
      <div className="sx-marquee-track sx-mono">
        {items.map((t, i) => (
          <span key={i}>{t}<span className="sx-red" style={{ paddingLeft: 48, paddingRight: 0 }}>✕</span></span>
        ))}
      </div>
    </div>
  )
}

function Problem() {
  return (
    <section className="sx-band-cream">
      <div className="sx-wrap sx-section">
        <div className="sx-mono">The problem</div>
        <p className="sx-problem">
          Every outage is <span style={{ color: 'var(--red-ink)' }}>found late</span>, debugged by hand, and forgotten by the next one.
        </p>
      </div>
    </section>
  )
}

function HowItWorks() {
  const [step, setStep] = useState(0)
  const cur = STEPS[step]
  const last = STEPS.length - 1
  return (
    <section id="how" className="sx-wrap sx-section" style={{ gap: 36 }}>
      <div className="sx-head">
        <div className="sx-stack">
          <div className="sx-mono sx-muted-2">How it works</div>
          <h2 className="sx-h2">Four steps. One place.</h2>
        </div>
        <div className="sx-tabs" role="tablist" aria-label="Setu steps">
          {STEPS.map((s, i) => (
            <button
              key={s.label}
              type="button"
              role="tab"
              id={`sx-step-tab-${i}`}
              aria-selected={i === step}
              aria-controls="sx-step-panel"
              className={`sx-tab${i === step ? (i === last ? ' is-hot' : ' is-on') : ''}`}
              onClick={() => setStep(i)}
            >
              {pad(i + 1)} {s.label}
            </button>
          ))}
        </div>
      </div>
      <div className="sx-step" role="tabpanel" id="sx-step-panel" aria-labelledby={`sx-step-tab-${step}`}>
        <div className="sx-step-word" style={{ color: step === last ? 'var(--red)' : 'var(--cream)' }}>{cur.label.toUpperCase()}</div>
        <div className="sx-step-body">
          <p style={{ fontSize: 21, lineHeight: 1.5 }}>{cur.desc}</p>
          <ul className="sx-facts">
            {cur.facts.map((f) => <li key={f}><span className="sx-red" aria-hidden="true">→</span>{f}</li>)}
          </ul>
          <div style={{ display: 'flex', gap: 12 }}>
            <button type="button" className="sx-icon" aria-label="Previous step" onClick={() => setStep((step + last) % STEPS.length)}><ArrowLeft size={20} aria-hidden="true" /></button>
            <button type="button" className="sx-icon" aria-label="Next step" onClick={() => setStep((step + 1) % STEPS.length)}><ArrowRight size={20} aria-hidden="true" /></button>
          </div>
        </div>
      </div>
    </section>
  )
}

function Product() {
  const [pick, setPick] = useState(0)
  const cur = INCIDENTS[pick]
  return (
    <section id="product" className="sx-wrap sx-section" style={{ paddingTop: 40 }}>
      <div className="sx-head">
        <div className="sx-stack" style={{ maxWidth: 760 }}>
          <div className="sx-mono sx-red">The output</div>
          <h2 className="sx-h2">Setu doesn’t touch your system. It tells you <span className="sx-red">exactly what to change.</span></h2>
        </div>
        <div className="sx-mono sx-muted-2">Example data · click an incident</div>
      </div>
      <div className="sx-panel sx-product">
        <div className="sx-incidents">
          <div className="sx-mono sx-muted-2">Open incidents</div>
          {INCIDENTS.map((inc, i) => (
            <button key={inc.name} type="button" className={`sx-inc${i === pick ? ' is-on' : ''}`} aria-pressed={i === pick} onClick={() => setPick(i)}>
              <span className="sx-inc-top">
                <span style={{ fontWeight: 600, fontSize: 17 }}>{inc.name}</span>
                <span className="sx-mono" style={{ fontSize: 12, color: i === pick ? 'var(--red)' : 'var(--cream)' }}>{inc.type}</span>
              </span>
              <span className="sx-muted" style={{ fontSize: 15 }}>{inc.summary}</span>
            </button>
          ))}
        </div>
        <div className="sx-detail" aria-live="polite">
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
            <span className="sx-mono sx-red">Incident · {cur.type}</span>
            <span className="sx-mono sx-muted-2">Open</span>
          </div>
          <div style={{ fontSize: 'clamp(30px, 3.4vw, 40px)', fontWeight: 500, letterSpacing: '-0.02em' }}>{cur.name}</div>
          <div style={{ height: 1, background: 'var(--line)' }} />
          <div className="sx-stack" style={{ gap: 8 }}>
            <div className="sx-mono sx-muted-2">Probable cause</div>
            <div style={{ fontSize: 19, lineHeight: 1.45 }}>{cur.cause}</div>
          </div>
          <div className="sx-stack" style={{ gap: 10 }}>
            <div className="sx-mono sx-muted-2">Confidence</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
              <div className="sx-bar" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={cur.conf} aria-label="Confidence">
                <span style={{ width: `${cur.conf}%` }} />
              </div>
              <span style={{ fontSize: 24, fontWeight: 600 }}>{cur.conf}%</span>
            </div>
          </div>
          <div className="sx-fix">
            <div className="sx-mono">Suggested fix</div>
            <div style={{ fontSize: 'clamp(20px, 2.2vw, 26px)', fontWeight: 600, letterSpacing: '-0.01em', lineHeight: 1.25 }}>{cur.fix}</div>
          </div>
          <div className="sx-muted-2" style={{ fontFamily: "'Cutive Mono', monospace", fontSize: 14 }}>Evidence · {cur.evidence}</div>
        </div>
      </div>
    </section>
  )
}

function Features() {
  const [slide, setSlide] = useState(0)
  const last = WATCH.length - 1
  const clamp = (i) => Math.min(last, Math.max(0, i))
  const go = (i) => setSlide(clamp(i))
  const step = (d) => setSlide((s) => clamp(s + d)) // functional, so rapid clicks all count
  const touchX = useRef(null)
  return (
    <section id="features" style={{ borderTop: '1px solid var(--line-2)', overflow: 'hidden' }}>
      <div className="sx-wrap sx-section">
        <div className="sx-head">
          <div className="sx-stack">
            <div className="sx-mono sx-muted-2">Features</div>
            <h2 className="sx-h2">What Setu watches</h2>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span className="sx-mono sx-muted-2" aria-live="polite" style={{ minWidth: 72, textAlign: 'right' }}>{pad(slide + 1)} / {pad(WATCH.length)}</span>
            <button type="button" className="sx-icon" aria-label="Previous feature" disabled={slide === 0} onClick={() => step(-1)}><ArrowLeft size={20} aria-hidden="true" /></button>
            <button type="button" className="sx-icon" aria-label="Next feature" disabled={slide === last} onClick={() => step(1)}><ArrowRight size={20} aria-hidden="true" /></button>
          </div>
        </div>
        <div
          className="sx-carousel"
          role="region"
          aria-roledescription="carousel"
          aria-label="Features"
          tabIndex={0}
          onKeyDown={(e) => { if (e.key === 'ArrowRight') step(1); if (e.key === 'ArrowLeft') step(-1) }}
          onTouchStart={(e) => { touchX.current = e.touches[0].clientX }}
          onTouchEnd={(e) => {
            if (touchX.current == null) return
            const dx = e.changedTouches[0].clientX - touchX.current
            if (Math.abs(dx) > 40) step(dx < 0 ? 1 : -1)
            touchX.current = null
          }}
        >
          <div className="sx-track" style={{ transform: `translateX(calc(${-slide} * (min(340px, 80vw) + 20px)))` }}>
            {WATCH.map((w, i) => (
              <article key={w.title} className={`sx-panel sx-card${i === slide ? ' is-on' : ''}`} aria-label={`${i + 1} of ${WATCH.length}: ${w.title}`}>
                <span className="sx-mono sx-muted-2">{pad(i + 1)} / {pad(WATCH.length)}</span>
                <span className={`sx-card-big${w.hot ? ' sx-red' : ' sx-ghost'}`} style={w.hot ? { fontWeight: 700 } : undefined}>{w.big}</span>
                <span className="sx-stack" style={{ gap: 8 }}>
                  <span style={{ fontSize: 24, fontWeight: 600 }}>{w.title}</span>
                  <span className="sx-muted" style={{ fontSize: 17, lineHeight: 1.5 }}>{w.desc}</span>
                </span>
              </article>
            ))}
          </div>
        </div>
        <div className="sx-dots">
          {WATCH.map((w, i) => (
            <button key={w.title} type="button" className="sx-dot-hit" aria-label={`Show ${w.title}`} aria-current={i === slide} onClick={() => go(i)}>
              <span className={`sx-dot${i === slide ? ' is-on' : ''}`} />
            </button>
          ))}
        </div>
      </div>
    </section>
  )
}

function Drift() {
  const [pick, setPick] = useState(2)
  const cur = DRIFT[pick]
  return (
    <section id="drift" className="sx-band-cream">
      <div className="sx-wrap sx-section" style={{ gap: 44 }}>
        <div className="sx-head">
          <div className="sx-stack" style={{ maxWidth: 760 }}>
            <div className="sx-mono">Schema drift</div>
            <h2 className="sx-h2-lg">How bad is the drift?</h2>
            <p style={{ fontSize: 20, lineHeight: 1.5, color: '#3F3E39' }}>
              Your API can return 200 OK while the data inside is broken. Setu learns each API’s response shape from its
              first reply and rates every change after it.
            </p>
          </div>
          <div className="sx-tabs" role="tablist" aria-label="Kinds of change">
            {DRIFT.map((d, i) => (
              <button key={d.name} type="button" role="tab" aria-selected={i === pick} aria-controls="sx-drift-panel" className={`sx-tab sx-tab-light${i === pick ? ' is-on' : ''}`} onClick={() => setPick(i)}>
                {d.name}
              </button>
            ))}
          </div>
        </div>
        <div className="sx-scale">
          <div className="sx-scale-line" aria-hidden="true" />
          <div className={`sx-marker${cur.hot ? ' is-hot' : ''}`} style={{ left: `${cur.pos}%` }} aria-hidden="true" />
          <div className="sx-scale-ends"><span>TRIVIAL</span><span>CRITICAL</span></div>
        </div>
        <div className="sx-drift-card" role="tabpanel" id="sx-drift-panel">
          <div className="sx-stack" style={{ flex: '1 1 320px', gap: 10 }}>
            <div className="sx-mono" style={{ color: cur.tag === 'Ignored' ? '#55544E' : '#B0301A' }}>{cur.tag}</div>
            <div style={{ fontSize: 'clamp(36px, 4vw, 56px)', fontWeight: 600, letterSpacing: '-0.03em' }}>{cur.name}</div>
          </div>
          <div className="sx-stack" style={{ flex: '2 1 420px' }}>
            <div style={{ fontFamily: "'Cutive Mono', monospace", fontSize: 20 }}>{cur.example}</div>
            <p style={{ fontSize: 19, lineHeight: 1.5, color: '#3F3E39' }}>{cur.text}</p>
          </div>
        </div>
      </div>
    </section>
  )
}

function Scenario() {
  const [night, setNight] = useState('without')
  const withOn = night === 'with'
  return (
    <section id="scenario" className="sx-wrap sx-section">
      <div className="sx-head">
        <div className="sx-stack">
          <div className="sx-mono sx-muted-2">Scenario</div>
          <h2 className="sx-h2-lg">Same bug. Two Tuesday nights.</h2>
          <p className="sx-muted" style={{ fontSize: 20 }}>At 02:14 an upstream API quietly renames user.name to user.full_name.</p>
        </div>
        <div className="sx-switch" role="group" aria-label="Choose a night">
          <button type="button" className={`sx-tab${!withOn ? ' is-on' : ''}`} aria-pressed={!withOn} onClick={() => setNight('without')}>Without Setu</button>
          <button type="button" className={`sx-tab${withOn ? ' is-hot' : ''}`} aria-pressed={withOn} onClick={() => setNight('with')}>With Setu</button>
        </div>
      </div>
      {withOn ? (
        <div className="sx-night" style={{ background: 'var(--red)', color: '#000' }}>
          <ol style={{ borderLeft: '2px solid #000' }}>
            {NIGHTS.with.map(([t, d]) => <li key={t}><span className="sx-mono">{t}</span><span>{d}</span></li>)}
          </ol>
          <div className="sx-night-big" style={{ fontWeight: 700 }}>2 min</div>
        </div>
      ) : (
        <div className="sx-night sx-panel">
          <ol style={{ borderLeft: '2px solid #3A3A36' }}>
            {NIGHTS.without.map(([t, d]) => <li key={t}><span className="sx-mono">{t}</span><span className="sx-muted">{d}</span></li>)}
          </ol>
          <div className="sx-night-big sx-ghost" style={{ fontWeight: 300 }}>9h 26m</div>
        </div>
      )}
      <div className="sx-mono sx-muted-2" style={{ fontSize: 13 }}>Illustrative scenario · 1-minute probe interval</div>
    </section>
  )
}

function Compare() {
  return (
    <section id="compare" className="sx-band-white">
      <div className="sx-wrap sx-section">
        <div className="sx-stack">
          <div className="sx-mono">Why Setu wins</div>
          <h2 className="sx-h2-lg">Others tell you something broke.</h2>
          <p style={{ fontSize: 22, color: '#3F3E39' }}>Setu tells you how to fix it.</p>
        </div>
        <div className="sx-table-box">
          <table className="sx-table">
            <caption className="sx-mono">● yes · ○ partly · — no · vs. the typical tool in each category</caption>
            <thead>
              <tr>
                <th scope="col" style={{ fontWeight: 500, color: '#55544E' }}>Capability</th>
                <th scope="col" style={{ fontWeight: 500 }}>Uptime pingers</th>
                <th scope="col" style={{ fontWeight: 500 }}>Monitoring dashboards</th>
                <th scope="col" style={{ fontWeight: 500 }}>Log search</th>
                <th scope="col" className="is-setu" style={{ fontSize: 26, fontWeight: 700, borderRadius: '16px 16px 0 0' }}>SETU</th>
              </tr>
            </thead>
            <tbody>
              {COMPARE.map(([cap, a, b, c], i) => (
                <tr key={cap}>
                  <td>{cap}</td><td>{a}</td><td>{b}</td><td>{c}</td>
                  <td className="is-setu" style={i === COMPARE.length - 1 ? { borderRadius: '0 0 16px 16px' } : undefined}>●</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  )
}

function Security() {
  return (
    <section id="security" className="sx-wrap sx-section sx-sec" style={{ flexDirection: 'row' }}>
      <div className="sx-stack" style={{ flex: '1 1 420px', gap: 20 }}>
        <div className="sx-mono sx-red">Safe by design</div>
        <h2 className="sx-h2">Built so nobody can turn Setu against you.</h2>
      </div>
      <div style={{ flex: '1 1 520px', display: 'flex', flexDirection: 'column' }}>
        {SECURITY.map(([k, v]) => <div key={k} className="sx-sec-row"><b>{k}</b><span>{v}</span></div>)}
        <div className="sx-mono sx-muted-2" style={{ paddingTop: 24, lineHeight: 1.8 }}>
          React · Vite · Tailwind · Node 20 · Express · PostgreSQL · Supabase · Llama 3.3 70B
        </div>
      </div>
    </section>
  )
}

function FinalCta() {
  return (
    <section className="sx-cta">
      <div className="sx-cta-copy">
        <div className="sx-mono sx-red">Stop firefighting.</div>
        <h2>Know the fix before your users notice<span className="sx-red">.</span></h2>
        <div className="sx-row">
          <a className="sx-btn sx-btn-cream" href="/api/auth/google"><GoogleIcon /> Continue with Google</a>
          <a className="sx-btn sx-btn-line" href="/api/auth/github"><GitHubIcon /> Continue with GitHub</a>
        </div>
      </div>
      <div className="sx-checker sx-cta-art" aria-hidden="true">
        <Sunburst reverse style={{ width: 'min(440px, 80%)' }} />
      </div>
    </section>
  )
}

function Footer() {
  return (
    <footer className="sx-footer">
      <div className="sx-wrap sx-mono sx-muted-2">
        <span>SETU<span className="sx-red">.</span> · Smart Endpoint Troubleshooting Unit · Team Vanguard</span>
        <a href="#top" style={{ color: 'var(--cream)' }}>Back to top ↑</a>
      </div>
    </footer>
  )
}

// ---------------------------------------------------------------- page

export default function Landing() {
  useDarkPage()

  return (
    <div className="setu-site" data-page="landing">
      <Header />
      <main>
        <Hero />
        <Marquee />
        <Problem />
        <HowItWorks />
        <Product />
        <Features />
        <Drift />
        <Scenario />
        <Compare />
        <Security />
        <FinalCta />
      </main>
      <Footer />
    </div>
  )
}
