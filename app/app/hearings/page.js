'use client'
import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { createBrowserClient } from '../../lib/supabase'
import { watchlistStore } from '../../lib/watchlist-store'
import { loadHearingsData, selectScheduledHearings, formatHearingDate } from '../../lib/hearings-data.mjs'
import { createHearingsCalendar, downloadCalendarFile } from '../../lib/calendar-export.mjs'
import { isInterimPeriod, getNextBiennium, getCurrentBiennium, formatSessionDate } from '../../lib/session-config'
import { useSession } from '../../lib/useSession'
import { useViewer } from '../../lib/viewer-capabilities'
import Nav from '../components/Nav'
import PublicNav from '../components/PublicNav'
import ScoreBadge from '../components/ScoreBadge'
import VectorLoader from '../components/VectorLoader'
import LoadErrorCard from '../components/LoadErrorCard'
import { Bookmark, Calendar, Check } from 'lucide-react'

const LOCAL_CALENDAR_EXPORT = process.env.NEXT_PUBLIC_VECTOR_DESKTOP === 'true'

export default function HearingsPage() {
  const router = useRouter()
  const supabase = createBrowserClient()
  const [SESSION] = useSession()
  // Phase 12 Batch 3: auth state via the capabilities helper, not ad-hoc getUser().
  // Batch 6 adds `publicLayerEnabled` + `isAnonPublic` for the PublicNav swap
  // + Subscribe gating.
  const { user, capabilities, loading: viewerLoading, publicLayerEnabled } = useViewer()
  // Thread 15.2: gate isAnonPublic on !viewerLoading to stop the brief flash
  // of PublicNav (and bottom-Nav suppression) for authed viewers during the
  // useViewer() loading window.
  const isAnonPublic = !viewerLoading && publicLayerEnabled && !user

  const [hearings, setHearings]     = useState([])
  const [billHearings, setBillHearings] = useState([])
  const [watchedIds, setWatchedIds] = useState(new Set())
  const [loading, setLoading]       = useState(true)
  const [loadError, setLoadError]   = useState(false)
  const [chamber, setChamber]       = useState('All')
  const [view, setView]             = useState('upcoming')
  const [calCopied, setCalCopied]   = useState(false)
  const [calendarExporting, setCalendarExporting] = useState(false)
  const [calendarError, setCalendarError] = useState('')
  const isInterim = isInterimPeriod()

  useEffect(() => {
    if (viewerLoading) return
    let cancelled = false
    async function load() {
      setLoading(true)
      setLoadError(false)
      setHearings([])
      setBillHearings([])
      setWatchedIds(new Set())
      try {
        // PORTAL-2: anon viewers read watched-state from the device-local
        // backend when the public layer is on (watchlistStore(null) → local).
        if (user || capabilities.canSave) {
          const { data: wl, error } = await watchlistStore(user).ids()
          if (error) throw error
          if (cancelled) return
          setWatchedIds(new Set((wl || []).map(w => w.bill_id)))
        }

        const data = await loadHearingsData(supabase, SESSION)
        if (cancelled) return
        setHearings(data.hearings)
        setBillHearings(data.billHearings)
      } catch {
        if (!cancelled) setLoadError(true)
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [SESSION, user?.id, viewerLoading, capabilities.canSave])

  const filteredBillHearings = billHearings.filter(b => {
    if (chamber !== 'All' && b.chamber !== chamber) return false
    return true
  })

  const watchedHearings = filteredBillHearings.filter(b => watchedIds.has(b.bill_id))
  const allHearings = filteredBillHearings
  const displayBills = view === 'watched' ? watchedHearings : allHearings
  const scheduledHearings = selectScheduledHearings(hearings, { chamber })
  const watchedScheduledHearings = selectScheduledHearings(scheduledHearings, { watchedOnly: true, watchedIds })
  const displayHearings = view === 'watched' ? watchedScheduledHearings : scheduledHearings
  const allCount = new Set([...allHearings, ...scheduledHearings].map(h => h.bill_id)).size
  const watchedCount = new Set([...watchedHearings, ...watchedScheduledHearings].map(h => h.bill_id)).size

  function exportCalendar() {
    setCalendarError('')
    setCalendarExporting(true)
    try {
      const calendar = createHearingsCalendar(displayHearings, {
        session: SESSION, calendarName: `Vector WA — ${SESSION} Hearings`,
      })
      if (!calendar.eventCount) {
        setCalendarError('No upcoming scheduled hearings match these filters.')
        return
      }
      downloadCalendarFile(calendar.content, `Vector_WA_Hearings_${SESSION}.ics`)
    } catch (error) {
      setCalendarError(error.message || 'Could not export the calendar. Refresh the page and try again.')
    } finally {
      setCalendarExporting(false)
    }
  }

  return (
    <div style={{ paddingBottom: 20, fontFamily: 'var(--font-body)' }}>
      {/* Phase 12 Batch 6 — PublicNav for anon when flag is on */}
      {isAnonPublic && <PublicNav />}
      <div style={{
        background: 'rgba(14,16,20,0.95)',
        backdropFilter: 'blur(12px)',
        borderBottom: '1px solid var(--border)',
        padding: isAnonPublic ? '16px 16px 14px' : '52px 16px 14px',
        position: 'sticky', top: isAnonPublic ? 60 : 0, zIndex: 40,
      }}>
        <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', marginBottom: 4 }}>
          <h1 style={{ fontFamily: 'var(--font-display)', fontSize: 22, fontWeight: 700, color: 'var(--teal)', textShadow: '0 0 16px rgba(184,151,90,0.2)' }}>
            Hearings
          </h1>
          {/* The personal app exports a snapshot; a local webcal subscription
              would stop working when the app closes. Web subscriptions stay registered-only. */}
          {(user || LOCAL_CALENDAR_EXPORT) && (
            <button
              type="button"
              disabled={LOCAL_CALENDAR_EXPORT && (loading || loadError || calendarExporting)}
              title={LOCAL_CALENDAR_EXPORT ? 'Save the filtered upcoming hearings as a calendar file. Export again when schedules change.' : undefined}
              onClick={async (e) => {
                e.preventDefault()
                if (LOCAL_CALENDAR_EXPORT) { exportCalendar(); return }
                const { data: { session: sess } } = await supabase.auth.getSession()
                if (!sess?.access_token) { alert('Please log in to subscribe.'); return }
                const base = window.location.origin
                window.location.href = `webcal://${base.replace(/^https?:\/\//, '')}/api/calendar/hearings.ics?token=${sess.access_token}`
              }}
              style={{
                padding: '4px 12px', borderRadius: 14, fontSize: 10, fontWeight: 600,
                background: 'transparent', color: 'var(--gold)',
                border: '1px solid rgba(184,151,90,0.35)',
                cursor: 'pointer', transition: 'all 0.15s',
                display: 'flex', alignItems: 'center', gap: 4,
                fontFamily: 'var(--font-mono)', textDecoration: 'none',
              }}
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>
              </svg>
              {LOCAL_CALENDAR_EXPORT ? (calendarExporting ? 'Exporting…' : 'Export calendar') : 'Subscribe'}
            </button>
          )}
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 12 }}>
          Committee schedules · WA Legislature
        </div>
        {calendarError && <div role="alert" style={{ fontSize: 12, color: 'var(--gold)', marginBottom: 12 }}>{calendarError}</div>}

        {isInterim && (() => {
          const next = typeof window !== 'undefined' ? getNextBiennium() : null
          const _hasRealNext = !!(next?.session && next?.start)
          const cur  = (typeof window !== 'undefined' ? getCurrentBiennium() : null) || { session: '2025-2026' }
          const nextSession = next?.session || 'next'
          const curSession  = cur?.session  || 'current'
          return (
            <div style={{
              background: 'var(--gold-pale)', border: '1px solid rgba(184,151,90,0.25)',
              borderRadius: 8, padding: '10px 12px', marginBottom: 12,
              fontSize: 11, color: 'var(--gold)', fontWeight: 500,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <span style={{ boxShadow: 'var(--gold-glow)', width: 6, height: 6, borderRadius: '50%', background: 'var(--gold)', display: 'inline-block', flexShrink: 0 }}/>
                <span>WA Legislature is in interim. Hearings resume when the {_hasRealNext ? `${nextSession} session opens ${formatSessionDate(next.start)}` : 'next session convenes'}.</span>
              </div>
              <div style={{ paddingLeft: 12, color: 'var(--text-muted)', fontWeight: 400, lineHeight: 1.5 }}>
                {curSession} bills that didn't pass are dead. The {nextSession} biennium begins {_hasRealNext ? formatSessionDate(next.start) : 'when the legislature reconvenes'}.
              </div>
            </div>
          )
        })()}

        {/* Phase 12 Batch 6 — hide the Upcoming/Watched toggle for anon
            visitors (no watchlist exists without a login). */}
        {user && (
          <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
            {['upcoming', 'watched'].map(v => (
              <button key={v} onClick={() => setView(v)} style={{
                padding: '5px 14px', borderRadius: 16, fontSize: 11, fontWeight: 500,
                background: view === v ? 'var(--teal)' : 'transparent',
                color: view === v ? 'var(--bg)' : 'var(--text-muted)',
                border: `1px solid ${view === v ? 'var(--teal)' : 'var(--border)'}`,
                cursor: 'pointer', transition: 'all 0.15s',
                boxShadow: view === v ? 'var(--teal-glow)' : 'none',
              }}>
                {v === 'upcoming' ? `All (${allCount})` : `Watched (${watchedCount})`}
              </button>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 2 }}>
          {['All', 'House', 'Senate'].map(c => (
            <button key={c} onClick={() => setChamber(c)} style={{
              padding: '4px 12px', borderRadius: 16, fontSize: 11, fontWeight: 500, flexShrink: 0,
              background: chamber === c ? 'var(--bg-surface)' : 'transparent',
              color: chamber === c ? 'var(--text-primary)' : 'var(--text-muted)',
              border: `1px solid ${chamber === c ? 'var(--border-light)' : 'var(--border)'}`,
              cursor: 'pointer', transition: 'all 0.15s',
            }}>{c}</button>
          ))}
        </div>
      </div>

      <div style={{ padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>

        {!loading && !loadError && displayHearings.length > 0 && (
          <div>
            <div style={{ fontSize: 9, color: 'var(--text-faint)', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 8 }}>
              Scheduled Hearings
            </div>
            {displayHearings.map(h => (
              <Link
                key={h.id}
                href={`/bill/${h.bill_id}`}
                prefetch={false}
                style={{
                  background: 'var(--bg-card)', border: '1px solid var(--border)',
                  borderRadius: 'var(--radius)', padding: '12px 14px', marginBottom: 7,
                  cursor: 'pointer', transition: 'border-color 0.2s',
                  display: 'block', textDecoration: 'none', color: 'inherit',
                }}
                onMouseEnter={e => e.currentTarget.style.borderColor = 'rgba(184,151,90,0.3)'}
                onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--border)'}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <ScoreBadge score={h.bills?.final_score} size="sm"/>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)', marginBottom: 2 }}>
                      {h.bills?.chamber === 'House' ? 'HB' : 'SB'} {h.bills?.bill_number}
                      {watchedIds.has(h.bill_id) && <Bookmark size={11} aria-hidden="true" fill="var(--gold)" stroke="var(--gold)" style={{ marginLeft: 6, verticalAlign: 'text-bottom' }} />}
                    </div>
                    <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)', lineHeight: 1.3, marginBottom: 4 }}>
                      {h.bills?.title || h.bills?.committee_name || `Bill ${h.bills?.bill_number}`}
                    </div>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 10, color: 'var(--teal)', fontFamily: 'var(--font-mono)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Calendar size={11} aria-hidden="true" /> {formatHearingDate(h.hearing_date)}
                      </span>
                      {h.committee_name && (
                        <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>{h.committee_name}</span>
                      )}
                      {h.tvw_link && (
                        <button
                          type="button"
                          onClick={e => { e.preventDefault(); e.stopPropagation(); window.open(h.tvw_link, '_blank', 'noopener,noreferrer') }}
                          style={{ fontSize: 10, color: 'var(--teal-mid)', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
                        >
                          TVW →
                        </button>
                      )}
                    </div>
                    {h.testimony_deadline && (
                      <div style={{ fontSize: 10, color: 'var(--gold)', marginTop: 3 }}>
                        Testimony deadline: {formatHearingDate(h.testimony_deadline)}
                      </div>
                    )}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        )}

        {loading ? (
          <VectorLoader label="Loading hearings" />
        ) : loadError ? (
          <LoadErrorCard label="hearings" />
        ) : isInterim && displayHearings.length === 0 && displayBills.length === 0 ? (
          /* 6B.5: Full interim empty state when no bill hearings are available */
          <div style={{
            padding: '40px 20px', textAlign: 'center',
            background: 'var(--bg-card)', border: '1px solid var(--border)',
            borderRadius: 'var(--radius)',
          }}>
            <div style={{ display: 'inline-flex', marginBottom: 12, color: 'var(--text-muted)', opacity: 0.7 }}>
              <Calendar size={28} aria-hidden="true" strokeWidth={1.5} />
            </div>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: 16, color: 'var(--teal)', marginBottom: 10 }}>
              Legislature is in interim
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.6, maxWidth: 320, margin: '0 auto' }}>
              Committee hearings will resume when the {(() => { const n = getNextBiennium(); const _hasRealNext = !!(n?.session && n?.start); return _hasRealNext ? `${n.session} session convenes on ${formatSessionDate(n.start)}` : 'next session convenes'; })()}.
              {(() => { const n = getNextBiennium(); return n?.prefilingOpens ? ` Pre-filing opens ${formatSessionDate(n.prefilingOpens)}.` : ''; })()}
            </div>
            <button
              onClick={() => router.push('/outcomes')}
              className="vec-cta-primary"
              style={{
                marginTop: 16, padding: '8px 20px',
                background: 'var(--teal)', color: 'var(--bg)',
                border: 'none', borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: 'pointer',
              }}
            >View session outcomes</button>
          </div>
        ) : displayHearings.length === 0 && displayBills.length === 0 ? (
          <div style={{
            padding: '40px 20px', textAlign: 'center',
            background: 'var(--bg-card)', border: '1px solid var(--border)',
            borderRadius: 'var(--radius)',
          }}>
            <div style={{ display: 'inline-flex', marginBottom: 12, color: 'var(--text-faint)', opacity: 0.6 }}>
              <Calendar size={28} aria-hidden="true" strokeWidth={1.5} />
            </div>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: 16, color: 'var(--teal)', marginBottom: 8 }}>
              {view === 'watched' ? 'No hearings on your watched bills' : 'No hearings scheduled right now'}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.6 }}>
              {view === 'watched'
                ? 'None of your watched bills have an upcoming hearing. Add more bills from Search, or switch to All to see everything on the calendar.'
                : isInterim
                  ? `Hearings resume when session opens. Check back in ${(function(){ const n = getNextBiennium(); return n?.session ? `the ${n.session} session` : 'the next session'; })()}.`
                  : 'No hearings posted yet this week. Committees typically publish schedules 3–5 days in advance — check back soon.'}
            </div>
          </div>
        ) : displayBills.length > 0 ? (
          <div>
            <div style={{ fontSize: 9, color: 'var(--text-faint)', letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 8 }}>
              {SESSION} · Bills with Hearings ({displayBills.length})
            </div>
            {displayBills.map((bill, idx) => (
              <Link
                key={bill.bill_id}
                href={`/bill/${bill.bill_id}`}
                prefetch={false}
                style={{
                  background: 'var(--bg-card)', border: '1px solid var(--border)',
                  borderRadius: 'var(--radius)', padding: '12px 14px', marginBottom: 6,
                  cursor: 'pointer', display: 'flex', alignItems: 'flex-start', gap: 12,
                  transition: 'border-color 0.2s',
                  borderLeft: watchedIds.has(bill.bill_id) ? '3px solid var(--gold)' : '1px solid var(--border)',
                  animation: `fadeUp 0.3s ease ${idx * 0.02}s both`,
                  textDecoration: 'none', color: 'inherit',
                }}
                onMouseEnter={e => e.currentTarget.style.borderColor = 'rgba(184,151,90,0.3)'}
                onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--border)'}
              >
                <ScoreBadge score={bill.final_score} size="sm"/>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                    <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                      {bill.chamber === 'House' ? 'HB' : 'SB'} {bill.bill_number}
                    </span>
                    {watchedIds.has(bill.bill_id) && <Bookmark size={10} aria-hidden="true" fill="var(--gold)" stroke="var(--gold)" />}
                    {bill.committee_passed && (
                      <span style={{ fontSize: 8, padding: '1px 6px', background: 'var(--teal-pale)', color: 'var(--teal)', border: '1px solid rgba(184,151,90,0.2)', borderRadius: 8, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                        <Check size={9} aria-hidden="true" strokeWidth={3} /> Pass
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)', lineHeight: 1.3, marginBottom: 4, overflow: 'hidden', textOverflow: 'ellipsis', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical' }}>
                    {bill.title || bill.committee_name || `Bill ${bill.bill_number}`}
                  </div>
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    {bill.hearing_date && (
                      <span style={{ fontSize: 10, color: 'var(--teal)', fontFamily: 'var(--font-mono)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                        <Calendar size={11} aria-hidden="true" /> {formatHearingDate(bill.hearing_date)}
                      </span>
                    )}
                    <span style={{ fontSize: 10, color: 'var(--text-faint)' }}>
                      {bill.committee_name || 'No committee assigned'}
                    </span>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        ) : null}
      </div>
      {!viewerLoading && !isAnonPublic && <Nav/>}
    </div>
  )
}
