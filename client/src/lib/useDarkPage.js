// useDarkPage — while a public page (website, login) is mounted, paint the page edges black
// and enable smooth anchor scrolling; restores the app's light defaults on unmount.

import { useEffect } from 'react'

export function useDarkPage() {
  useEffect(() => {
    const html = document.documentElement
    const prevBg = document.body.style.background
    const prevScroll = html.style.scrollBehavior
    const prevScheme = html.style.colorScheme
    document.body.style.background = '#000'
    html.style.colorScheme = 'dark'
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) html.style.scrollBehavior = 'smooth'
    return () => {
      document.body.style.background = prevBg
      html.style.scrollBehavior = prevScroll
      html.style.colorScheme = prevScheme
    }
  }, [])
}
