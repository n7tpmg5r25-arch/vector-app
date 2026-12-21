'use client'

import { useEffect } from 'react'

export default function RegisterSW() {
  useEffect(() => {
    // The Mac app already bundles its shell. Avoid retaining a second shell
    // cache across local rebuilds on its stable loopback address.
    if (process.env.NEXT_PUBLIC_VECTOR_DESKTOP === 'true') return
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {
        // SW registration failed — non-critical, app works fine without it
      })
    }
  }, [])

  return null
}
