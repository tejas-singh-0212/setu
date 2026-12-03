// Login — public sign-in page in the website's look (black / cream / signal red).
// Styles: styles/landing.css (.sx-login…), scoped under .setu-site.

import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { ArrowLeft } from 'lucide-react'
import { Sunburst, GoogleIcon, GitHubIcon } from '../components/Brand'
import { useDarkPage } from '../lib/useDarkPage'
import '../styles/landing.css'

const POINTS = [
  'Probes for websites & REST APIs — uptime, latency, SSL, DNS and schema',
  'Rules + LLM diagnosis with 3 suggested remedies per incident',
  'Every suggested fix stored with the incident history',
]

export default function Login() {
  useDarkPage()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [checking, setChecking] = useState(true)
  // The OAuth callback sends the user back here when the exchange fails
  // (consent denied, state mismatch, provider outage).
  const oauthError = params.get('error') === 'oauth'

  // Already signed in? Skip straight to the dashboard.
  useEffect(() => {
    ;(async () => {
      try {
        const res = await fetch('/api/auth/me', { credentials: 'include' })
        if (res.ok) navigate('/dashboard', { replace: true })
        else setChecking(false)
      } catch {
        setChecking(false)
      }
    })()
  }, [navigate])

  return (
    <div className="setu-site sx-login" data-page="login">
      {/* Art panel */}
      <div className="sx-checker sx-login-art" aria-hidden="true">
        <Sunburst style={{ width: 'min(520px, 78%)' }} />
      </div>

      {/* Sign-in panel */}
      <main className="sx-login-panel">
        <div className="sx-login-top">
          <Link to="/" className="sx-logo">SETU<span className="sx-red">.</span></Link>
          <Link to="/" className="sx-btn sx-btn-line sx-btn-sm">
            <ArrowLeft size={18} aria-hidden="true" /> Back to site
          </Link>
        </div>

        <div className="sx-login-body">
          <div className="sx-stack" style={{ gap: 10 }}>
            <div className="sx-mono sx-red">Setu · (n.) a bridge</div>
            <div className="sx-mono" style={{ fontSize: 15 }} role="text" aria-label="Smart Endpoint Troubleshooting Unit">
              <b className="sx-red">S</b>mart <b className="sx-red">E</b>ndpoint <b className="sx-red">T</b>roubleshooting <b className="sx-red">U</b>nit
            </div>
          </div>

          <h1 className="sx-login-title">Sign in to Setu<span className="sx-red">.</span></h1>
          <p className="sx-muted" style={{ fontSize: 19, lineHeight: 1.5, maxWidth: 460 }}>
            Watch your websites and APIs. Get the exact fix when something breaks.
          </p>

          {checking ? (
            <div className="sx-login-checking" role="status">
              <span className="sx-spinner" aria-hidden="true" />
              <span className="sx-mono sx-muted-2">Checking session…</span>
            </div>
          ) : (
            <div className="sx-login-actions">
              {oauthError && (
                <p className="sx-login-error" role="alert">Sign-in did not complete. Please try again.</p>
              )}
              <a className="sx-btn sx-btn-cream" href="/api/auth/google"><GoogleIcon /> Continue with Google</a>
              <a className="sx-btn sx-btn-line" href="/api/auth/github"><GitHubIcon /> Continue with GitHub</a>
            </div>
          )}

          <ul className="sx-facts" style={{ marginTop: 8 }}>
            {POINTS.map((p) => <li key={p}><span className="sx-red" aria-hidden="true">→</span>{p}</li>)}
          </ul>
        </div>

        <footer className="sx-login-foot sx-mono sx-muted-2">
          <span>Free during the demo period · no credit card</span>
          <span>By signing in you agree to the terms</span>
        </footer>
      </main>
    </div>
  )
}
