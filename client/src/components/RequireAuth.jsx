// RequireAuth — wraps protected routes; redirects to /login on 401.
//
// The session is checked once per page load and the result is kept in
// lib/session.js. Every guarded route mounts its own <RequireAuth>, so without
// a shared result each navigation would show the skeleton again and fire
// another /api/auth/me request. lib/api.js clears the result on any 401, so an
// expired session still sends the user to /login.

import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Skeleton } from './Skeleton'
import { getSessionCheck, setSessionCheck } from '../lib/session'

export const RequireAuth = ({ children }) => {
  const navigate = useNavigate()
  const location = useLocation()
  const [authChecked, setAuthChecked] = useState(getSessionCheck() !== null)

  useEffect(() => {
    const known = getSessionCheck()
    if (known !== null) {
      // Already answered (another route checked, or the user logged out).
      if (!known) navigate('/login', { state: { from: location }, replace: true })
      return undefined
    }
    let alive = true
    ;(async () => {
      let signedIn = false
      try {
        signedIn = (await fetch('/api/auth/me', { credentials: 'include' })).ok
      } catch { /* unreachable: treat as not signed in */ }
      setSessionCheck(signedIn)
      if (!alive) return
      setAuthChecked(true)
      if (!signedIn) navigate('/login', { state: { from: location }, replace: true })
    })()
    return () => { alive = false }
    // `location` is only read when a redirect is needed; depending on it would
    // re-run this effect on every navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigate])

  if (!authChecked) return <Skeleton lines={3} />
  return children
}
