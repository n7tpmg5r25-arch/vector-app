"use client"

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { createBrowserClient } from '../../lib/supabase'
import { useViewer } from '../../lib/viewer-capabilities'
import { getCurrentSession } from '../../lib/session-config'
import { formatSyncTimestamp, readLatestImport } from '../../lib/sync-display.cjs'

/**
 * Global app footer -- Option B Utility Footer (Thread 33, 2026-04-28).
 *
 * Two-row layout (mobile-only, 480px column):
 *
 *   Row 1: byline (top) + freshness signal (bottom).
 *   Row 2: utility links (top) + role-branched right slot (bottom):
 *            * public  -> small brass launch pill "Public launch . mid 2027"
 *            * owner   -> null (Brand v1.2 dropped firm attribution; Thread 43)
 *            * client  -> null (suppressed; client portal pages own their
 *                         per-page footer)
 *
 * Layer-correctness (Universal Guardrail G6 -- globally mounted):
 *   Footer.js is mounted in app/app/layout.tsx and renders on every route
 *   across all three viewer layers (public, owner, client). The
 *   viewer-aware right-slot branch preserves Thread 19.1's pattern --
 *   relocated from its own bottom row to Row 2's right column, but the
 *   public-vs-internal brand split is intact.
 *
 * Row 2 adds Methodology + How it works to the link rail. Both already
 * existed in the top-nav (PublicNav for anon, Nav for owner) but had no
 * footer entry point -- a trust signal added per Thread 33 spec.
 *
 * Thread 58 update (2026-05-01) -- Row 2 now renders for role==='public'
 * only. Owner + client viewers get a leaner footer (Row 1: byline + freshness
 * only) and reach the four reference pages (Disclaimers / About /
 * Methodology / How it works) via the SideDrawer's Reference section. Anon
 * viewers keep the link rail for ambient discovery + SEO link-juice into
 * the public-allowlist routes ahead of the mid-2027 launch.
 *
 * Thread 65 follow-up (2026-05-03) -- Row 2 also suppressed on /login.
 * The login page now carries its own LEARN MORE CTA pair (Methodology +
 * About) directly under the sign-in card, so the footer link rail below
 * it would be redundant chrome. /login keeps Row 1 (byline + freshness)
 * for the same reason every other surface does.
 *
 * Thread 58.6 (2026-05-01) -- "Refreshed nightly" replaced with a real sync
 * timestamp from the active session's sync-v2 importer log (not score
 * snapshots or historical backfills). Format Pacific-zone relative + absolute. Stale-aware: when last
 * sync >25h ago, copy + color shift to Rust (#c44730) signaling a missed
 * nightly run. Lobbyists planning around 8am hearings need this to be
 * real and decision-grade per Brand Guide §05.
 */

export default function Footer() {
  const { capabilities, loading } = useViewer()
  const role = capabilities?.role
  const pathname = usePathname()
  const isLoginPage = pathname === '/login'
  const [latestImport, setLatestImport] = useState(null)
  const [unavailable, setUnavailable] = useState(false)
  const [now, setNow] = useState(() => new Date())
  const failed = latestImport && !(latestImport.errors === null || (Array.isArray(latestImport.errors) && latestImport.errors.length === 0))
  const freshness = unavailable ? { copy: 'Sync status unavailable', stale: true }
    : failed ? { copy: 'Latest legislative sync reported an error', stale: true }
    : formatSyncTimestamp(latestImport?.ran_at, now)

  // Recheck on navigation, resume, and every five visible minutes. Reformat
  // every minute so an open app cannot label an older calendar day as today.
  useEffect(() => {
    let mounted = true
    let pending = false
    const supabase = createBrowserClient()
    async function refresh() {
      if (document.visibilityState === 'hidden' || pending) return
      pending = true
      try {
        const row = await readLatestImport(supabase, getCurrentSession())
        if (mounted) { setLatestImport(row); setUnavailable(!row); setNow(new Date()) }
      } catch {
        if (mounted) setUnavailable(true)
      } finally { pending = false }
    }
    refresh()
    const refreshTimer = window.setInterval(refresh, 5 * 60 * 1000)
    const clockTimer = window.setInterval(() => setNow(new Date()), 60 * 1000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      mounted = false
      window.clearInterval(refreshTimer)
      window.clearInterval(clockTimer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [pathname])

  // AUDIT-1 (2026-07-02): /welcome ships its own complete marketing footer
  // (link rail + byline + copyright), so the global footer duplicated the
  // rail directly beneath it. Suppress here -- after all hooks, since
  // Footer persists across route changes and hook order must not vary.
  if (pathname === '/welcome') return null

  // Row 2 right slot -- viewer-branched per G6 (Thread 19.1 pattern).
  let rightSlot = null
  if (!loading) {
    if (role === 'public') {
      rightSlot = (
        <span
          style={{
            display: 'inline-block',
            padding: '3px 10px',
            border: '1px solid #b8975a',
            borderRadius: 999,
            color: '#d4b47a',
            fontSize: 10,
            fontWeight: 600,
            letterSpacing: '0.05em',
            textTransform: 'uppercase',
            whiteSpace: 'nowrap',
          }}
        >
          Public launch &middot; mid 2027
        </span>
      )
    }
    // role === 'owner' | 'client' -> rightSlot stays null
    //   (Brand v1.2 dropped firm attribution; client portal pages render
    //   their own per-page footer.)
  }

  const linkStyle = {
    color: '#d4b47a',
    textDecoration: 'none',
  }

  return (
    <footer
      style={{
        borderTop: '1px solid #232530',
        background: '#0e1014',
        padding: '16px 24px 90px 24px',
        fontFamily: 'var(--font-karla, Karla, sans-serif)',
        fontSize: 12,
        lineHeight: 1.5,
        color: '#7a8090',
        textAlign: 'center',
      }}
    >
      <div
        style={{
          maxWidth: 460,
          margin: '0 auto',
          display: 'flex',
          flexDirection: 'column',
          gap: 14,
        }}
      >
        {/* Row 1 -- byline + freshness signal */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 4,
          }}
        >
          <span style={{ color: '#9aa0b0' }}>
            Vector | WA &mdash; open-source bill intelligence for Washington State
          </span>
          <span
            style={{
              color: freshness?.stale ? 'var(--danger, #d4614a)' : 'var(--text-faint)',
              fontSize: 11,
              letterSpacing: '0.02em',
              fontStyle: 'normal',
              fontFamily: 'var(--font-mono, "DM Mono", monospace)',
            }}
          >
            {freshness?.copy || 'Checking legislative sync…'}
          </span>
        </div>

        {/* Row 2 -- utility links + role-branched right slot.
            Thread 58: anon-only. Owner + client viewers reach the four
            reference pages via the SideDrawer's Reference section.
            Thread 65 follow-up (2026-05-03): also suppressed on /login --
            the LoginPage now ships its own LEARN MORE CTA pair, so the
            Row 2 link rail would be redundant chrome below it. */}
        {role === 'public' && !isLoginPage && (
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
              paddingTop: 10,
              borderTop: '1px solid #1e2028',
            }}
          >
            <span>
              <Link href="/disclaimers" style={linkStyle}>
                Disclaimers
              </Link>
              {' · '}
              <Link href="/roadmap" style={linkStyle}>
                Roadmap
              </Link>
              {' · '}
              <Link href="/methodology" style={linkStyle}>
                Methodology
              </Link>
              {process.env.NEXT_PUBLIC_VECTOR_DESKTOP !== 'true' && <>
                {' · '}
                <Link href="/install" style={linkStyle}>
                  Install
                </Link>
              </>}
            </span>
            {rightSlot && <span>{rightSlot}</span>}
          </div>
        )}
      </div>
    </footer>
  )
}
