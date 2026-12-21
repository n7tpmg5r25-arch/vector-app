'use client'
import { withVerifiedBills } from '../../../lib/source-test-bills.cjs'
/**
 * Vector | WA — /committees/[slug] (Phase 11.1 + roster)
 *
 * Committee detail page. Order of information (top → bottom):
 *   1. Upcoming meetings (PRIMARY)
 *   2. Tracked bills in this committee (SECONDARY)
 *   3. Roster — committee members with role badges
 */
import { useEffect, useRef, useState } from 'react'
import { useRouter, useParams } from 'next/navigation'
import Link from 'next/link'
import { createBrowserClient } from '../../../lib/supabase'
import { watchlistStore } from '../../../lib/watchlist-store'
import { useSession } from '../../../lib/useSession'
import { useViewer } from '../../../lib/viewer-capabilities'
import { isInterimPeriod, getCurrentBiennium, getNextBiennium, formatSessionDate } from '../../../lib/session-config'
import Nav from '../../components/Nav'
import PublicNav from '../../components/PublicNav'
import ScoreBadge from '../../components/ScoreBadge'
import VectorLoader from '../../components/VectorLoader'
import LoadErrorCard from '../../components/LoadErrorCard'
import { sessionRoster, sessionCommittees } from '../../../lib/session-roster.cjs'
import { Check, Bell } from 'lucide-react'

function fmtTime(t) {
  if (!t) return ''
  const [h, m] = t.split(':').map(Number)
  return `${h % 12 || 12}${m ? ':' + String(m).padStart(2, '0') : ''}${h >= 12 ? 'pm' : 'am'}`
}

function fmtDay(s) {
  return new Date(s + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

export default function CommitteeDetail() {
  const router = useRouter()
  const params = useParams()
  const slug = params?.slug
  const supabase = createBrowserClient()
  const [SESSION] = useSession()
  const { user, capabilities, loading: viewerLoading, publicLayerEnabled } = useViewer()
  // Thread 15.2: gate isAnonPublic on !viewerLoading so authed users no longer
  // flash PublicNav (and lose the bottom Nav) during the auth resolve window.
  const isAnonPublic = !viewerLoading && publicLayerEnabled && !user

  const [committee, setCommittee] = useState(null)
  const [meetings, setMeetings] = useState([])
  const [bills, setBills] = useState([])
  const [members, setMembers] = useState([])
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [loadError, setLoadError] = useState(false)
  // Phase 11.2 — follow state
  const [follow, setFollow] = useState(null) // { alerts_enabled } or null
  const [followBusy, setFollowBusy] = useState(false)
  const [followError, setFollowError] = useState(false)
  const loadGeneration = useRef(0)
  // Thread 105 — "YOUR TRACKED BILLS" float-to-top
  const [watchedIds, setWatchedIds] = useState(new Set())

  useEffect(() => {
    loadGeneration.current++
    if (!slug) return
    if (viewerLoading) return
    let cancelled = false
    setLoading(true); setLoadError(false); setNotFound(false); setFollow(null)
    setFollowBusy(false); setFollowError(false); setCommittee(null); setWatchedIds(new Set())
    setMembers([]); setMeetings([]); setBills([])
    async function load() {
      // A legacy dictionary entry does not establish membership in the new session.
      const announced = sessionCommittees(SESSION).find(c => c.slug === slug)
      if (sessionRoster(SESSION) && !announced) { setNotFound(true); setLoading(false); return }
      // 1. Committee
      const { data: storedCommittee, error: committeeError } = await supabase
        .from('committees')
        .select('id, name, chamber, slug, is_rules')
        .eq('slug', slug)
        .maybeSingle()
      if (committeeError) throw committeeError
      if (cancelled) return
      const cmte = announced ? { ...storedCommittee, ...announced } : storedCommittee

      if (!cmte) { setNotFound(true); setLoading(false); return }
      setCommittee(cmte)

      const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })

      // AUDIT-6 S2 (2026-07-09): follow-state, meetings, bills, and roster
      // are independent once the committee row is loaded — they used to run
      // in series and now fire in one Promise.all. The watched-ids read stays
      // after, because it needs the bill list. Queries and state-sets are
      // unchanged.

      // Phase 11.2 — load current follow state (user comes from useViewer hook)
      const followP = user && cmte.id
        ? supabase
            .from('user_followed_committees')
            .select('alerts_enabled')
            .eq('user_id', user.id)
            .eq('committee_id', cmte.id)
            .maybeSingle()
        : Promise.resolve({ data: null })

      // 2. Meetings (upcoming first, limit 20)
      const mtgsP = supabase
        .from('committee_meetings')
        .select('id, meeting_date, meeting_time, location, meeting_type, is_joint, agenda_url, meeting_agenda_items(id, bill_id)')
        .eq('committee_name', cmte.name)
        .eq('chamber', cmte.chamber)
        .eq('session', SESSION)
        .gte('meeting_date', today)
        .order('meeting_date', { ascending: true })
        .order('meeting_time', { ascending: true })
        .limit(20)

      // 3. Bills in this committee (sorted by score)
      const billsP = withVerifiedBills(supabase
        .from('bills')
        .select('bill_id, bill_number, title, final_score, stage, chamber, committee_passed, has_public_hearing, stalled, prime_sponsor, prime_party'))
        .eq('session', SESSION)
        .eq('committee_name', cmte.name)
        .eq('chamber', cmte.chamber)
        .order('final_score', { ascending: false })
        .limit(500)

      // Announcements are session-scoped; the legacy committee_members table is not.
      const memP = announced ? Promise.resolve({ data: announced.members }) :
        supabase.from('legislator_committee_seats')
          .select('legislator_name, member_id, role').eq('session', SESSION)
          .eq('committee_name', cmte.name).eq('chamber', cmte.chamber)

      const [followRes, mtgsRes, billsRes, memRes] =
        await Promise.all([followP, mtgsP, billsP, memP])

      if (cancelled) return
      for (const result of [mtgsRes, billsRes, memRes]) if (result.error) throw result.error
      setFollowError(!!followRes.error)
      if (user && !followRes.error) setFollow(followRes.data || null)
      setMeetings(mtgsRes.data || [])
      const bs = billsRes.data
      setBills(bs || [])

      // Thread 105 — fetch which of this committee's bills the user tracks
      let watched = new Set()
      // PORTAL-2: anon watched-state via the device-local backend when
      // the public layer is on.
      if ((user || capabilities.canSave) && (bs || []).length > 0) {
        const { data: wData } = await watchlistStore(user).ids({ billIds: (bs || []).map(b => b.bill_id) })
        watched = new Set((wData || []).map(d => d.bill_id))
      }
      if (cancelled) return
      setWatchedIds(watched)
      setMembers(announced ? announced.members : (memRes.data || []).map(m => ({ ...m, member_name: m.legislator_name, title: m.role === 'member' ? 'Member' : (m.role || '').replaceAll('_', ' ') })))

      setLoading(false)
    }
    load().catch(error => { if (!cancelled) { console.error('Committee load failed:', error.message); setLoadError(true); setLoading(false) } })
    return () => { cancelled = true; loadGeneration.current++ }
  }, [slug, SESSION, user?.id, viewerLoading, capabilities.canSave])

  // Ignore personal-state responses after the user changes committee or session.
  async function updateFollow(action) {
    if (!user || !committee?.id || followBusy || followError) return
    const generation = loadGeneration.current
    setFollowBusy(true)
    try {
      const next = action === 'alerts' ? !follow?.alerts_enabled : true
      let query = supabase.from('user_followed_committees')
      if (action === 'follow') query = query.upsert(
        { user_id: user.id, committee_id: committee.id, alerts_enabled: true },
        { onConflict: 'user_id,committee_id' },
      )
      else if (action === 'unfollow') query = query.delete().eq('user_id', user.id).eq('committee_id', committee.id)
      else query = query.update({ alerts_enabled: next }).eq('user_id', user.id).eq('committee_id', committee.id)
      const { error } = await query
      if (generation !== loadGeneration.current) return
      if (error) throw error
      setFollow(action === 'unfollow' ? null : { alerts_enabled: next })
    } catch {
      if (generation === loadGeneration.current) setFollowError(true)
    } finally {
      if (generation === loadGeneration.current) setFollowBusy(false)
    }
  }

  if (notFound) {
    return (
      <div style={{ paddingBottom: 110, fontFamily: 'var(--font-body)' }}>
        {isAnonPublic && <PublicNav />}
        <div style={{ padding: 60, textAlign: 'center' }}>
          <div style={{ fontSize: 16, color: 'var(--text-muted)', marginBottom: 12 }}>{sessionRoster(SESSION) ? `This committee is not in the reviewed ${SESSION} directory. Older committees remain available in their historical session.` : 'Committee not found.'}</div>
          <button onClick={() => router.push('/committees')} style={{
            padding: '8px 16px', fontSize: 12, background: 'var(--teal)', color: 'var(--bg)',
            border: 'none', borderRadius: 8, cursor: 'pointer',
          }}>Back to Committees</button>
        </div>
        {!viewerLoading && !isAnonPublic && <Nav />}
      </div>
    )
  }

  return (
    <div style={{ paddingBottom: 110, fontFamily: 'var(--font-body)' }}>
      {/* Phase 12 Batch 6 — PublicNav for anon when flag is on */}
      {isAnonPublic && <PublicNav />}
      {/* HEADER */}
      <div style={{
        background: 'rgba(14,16,20,0.95)',
        backdropFilter: 'blur(12px)',
        borderBottom: '1px solid var(--border)',
        padding: isAnonPublic ? '16px 16px 14px' : '52px 16px 14px',
        position: 'sticky', top: isAnonPublic ? 60 : 0, zIndex: 40,
      }}>
        <button onClick={() => router.push('/committees')} style={{
          background: 'none', border: 'none', color: 'var(--text-faint)', fontSize: 11,
          cursor: 'pointer', padding: 0, marginBottom: 6, fontFamily: 'var(--font-mono)',
        }}>← All committees</button>
        <h1 style={{
          fontFamily: 'var(--font-display)', fontSize: 20, fontWeight: 700,
          color: 'var(--teal)', textShadow: '0 0 16px rgba(184,151,90,0.2)',
          lineHeight: 1.2,
        }}>
          {committee?.name || '…'}
        </h1>
        {committee && (
          <div style={{ marginTop: 4, fontSize: 10, color: 'var(--text-faint)', fontFamily: 'var(--font-mono)', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
            {committee.chamber} · {SESSION} {committee.is_rules ? '· Rules / Floor Queue' : ''}
          </div>
        )}

        {/* Phase 11.2 — Follow / alerts toggle (capability-gated in Batch 6) */}
        {followError && <LoadErrorCard label="committee follow settings" />}
        {!loading && !loadError && !followError && committee?.id && user && capabilities?.canFollow && (
          <div style={{ marginTop: 10, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            {!follow ? (
              <button
                onClick={() => updateFollow('follow')}
                disabled={followBusy}
                style={{
                  padding: '6px 12px', fontSize: 11, fontWeight: 600,
                  background: 'var(--teal)', color: 'var(--bg)', border: 'none',
                  borderRadius: 6, cursor: followBusy ? 'wait' : 'pointer',
                  fontFamily: 'var(--font-mono)', letterSpacing: '0.04em',
                  textTransform: 'uppercase',
                }}
              >
                + Follow Committee
              </button>
            ) : (
              <>
                <button
                  onClick={() => updateFollow('unfollow')}
                  disabled={followBusy}
                  style={{
                    padding: '6px 12px', fontSize: 11, fontWeight: 600,
                    background: 'transparent', color: 'var(--teal)',
                    border: '1px solid var(--teal)', borderRadius: 6,
                    cursor: followBusy ? 'wait' : 'pointer',
                    fontFamily: 'var(--font-mono)', letterSpacing: '0.04em',
                    textTransform: 'uppercase',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Check size={11} aria-hidden="true" strokeWidth={3} /> Following
                  </span>
                </button>
                <button
                  onClick={() => updateFollow('alerts')}
                  disabled={followBusy}
                  title={follow.alerts_enabled
                    ? 'Alerts on — you will be emailed when new meetings are scheduled'
                    : 'Alerts off — committee appears in your follows but no emails'}
                  style={{
                    padding: '6px 10px', fontSize: 10,
                    background: follow.alerts_enabled ? 'rgba(184,151,90,0.15)' : 'var(--bg-card)',
                    color: follow.alerts_enabled ? 'var(--gold)' : 'var(--text-faint)',
                    border: '1px solid ' + (follow.alerts_enabled ? 'rgba(184,151,90,0.4)' : 'var(--border)'),
                    borderRadius: 6, cursor: followBusy ? 'wait' : 'pointer',
                    fontFamily: 'var(--font-mono)', letterSpacing: '0.04em',
                    textTransform: 'uppercase',
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                    <Bell size={11} aria-hidden="true" /> Alerts: {follow.alerts_enabled ? 'On' : 'Off'}
                  </span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {loadError ? <LoadErrorCard label="this committee" style={{ margin: 16 }} /> : loading ? (
        <VectorLoader label="Loading committee" />
      ) : (
        <>

          {/* SECTION 1 — UPCOMING MEETINGS */}
          <Section title="Upcoming Meetings" subtitle={`${meetings.length} scheduled`} primary>
            {meetings.length === 0 ? (
              <EmptyCard>
                No scheduled meetings yet. Committee agendas typically post 5–7 days ahead during session, day-of during interim.
              </EmptyCard>
            ) : (
              <>
              {/* ER-B4 (A8) — interim work-session context. Between sessions every
                  meeting here is a work session with no bills, so each card reads
                  "0 bills"; this note keeps that from looking like a broken feed. */}
              {isInterimPeriod() && (
                <div style={{
                  marginBottom: 6, padding: '9px 12px',
                  background: 'rgba(184,151,90,0.06)',
                  border: '1px solid rgba(184,151,90,0.22)',
                  borderRadius: 'var(--radius)',
                  fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5,
                }}>
                  <span style={{ fontFamily: 'var(--font-mono)', fontSize: 10, fontWeight: 700, color: 'var(--gold)', letterSpacing: '0.08em', textTransform: 'uppercase' }}>Interim · </span>
                  these are committee work sessions — no bills are on agendas between sessions.
                </div>
              )}
              {meetings.map(m => (
                <div key={m.id} style={{
                  background: 'var(--bg-card)', border: '1px solid var(--border)',
                  borderRadius: 'var(--radius)', padding: '12px 14px', marginBottom: 6,
                  display: 'flex', gap: 12, alignItems: 'flex-start',
                }}>
                  <div style={{ minWidth: 72 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-primary)', fontFamily: 'var(--font-display)' }}>
                      {fmtDay(m.meeting_date)}
                    </div>
                    {m.meeting_time && (
                      <div style={{ fontSize: 11, color: 'var(--teal)', fontFamily: 'var(--font-mono)' }}>
                        {fmtTime(m.meeting_time)}
                      </div>
                    )}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 3, flexWrap: 'wrap' }}>
                      {m.meeting_type && (
                        <span style={{
                          fontSize: 9, padding: '1px 6px', borderRadius: 8,
                          color: 'var(--text-muted)', border: '1px solid var(--border)',
                          fontFamily: 'var(--font-mono)',
                        }}>{m.meeting_type}</span>
                      )}
                      {m.is_joint && (
                        <span style={{
                          fontSize: 9, padding: '1px 6px', borderRadius: 8, fontWeight: 600,
                          color: 'var(--gold)', border: '1px solid rgba(184,151,90,0.3)',
                        }}>JOINT</span>
                      )}
                      <span style={{ fontSize: 10, color: 'var(--text-muted)', fontFamily: 'var(--font-mono)' }}>
                        {(m.meeting_agenda_items || []).filter(a => a.bill_id).length} bills
                      </span>
                    </div>
                    {m.location && (
                      <div style={{ fontSize: 11, color: 'var(--text-faint)' }}>{m.location}</div>
                    )}
                    {m.agenda_url && (
                      <a href={m.agenda_url} target="_blank" rel="noopener noreferrer" style={{
                        fontSize: 10, color: 'var(--teal)', textDecoration: 'underline',
                        fontFamily: 'var(--font-mono)',
                      }}>View agenda →</a>
                    )}
                  </div>
                </div>
              ))}
              </>
            )}
          </Section>

          {/* SECTION 2 — BILLS IN THIS COMMITTEE */}
          {(() => {
            const remainingBills = bills.filter(b => !watchedIds.has(b.bill_id))
            const myBills = bills.filter(b => watchedIds.has(b.bill_id))
            const subtitle = watchedIds.size > 0
              ? `${watchedIds.size} tracked · ${bills.length} bills by score`
              : `${bills.length} bills by score`
            return (
              <Section title="Bills in Committee" subtitle={subtitle}>
                {bills.length === 0 ? (
                  <EmptyCard>No bills are currently in this committee. Activity will appear once bills get referred or scheduled here.</EmptyCard>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {/* Thread 105 — YOUR TRACKED BILLS pinned section */}
                    {myBills.length > 0 && (
                      <>
                        <div style={{
                          fontSize: 9, fontFamily: 'var(--font-mono)', fontWeight: 700,
                          color: 'var(--teal)', letterSpacing: '0.08em', textTransform: 'uppercase',
                          marginBottom: 2,
                        }}>YOUR TRACKED BILLS</div>
                        {myBills.map(b => (
                          <Link key={b.bill_id} href={'/bill/' + b.bill_id} prefetch={false} style={{
                            display: 'flex', alignItems: 'center', gap: 10,
                            padding: '8px 10px', borderRadius: 6, cursor: 'pointer',
                            background: 'var(--bg-card)',
                            border: '1px solid var(--border)',
                            borderLeft: '3px solid var(--teal)',
                            textDecoration: 'none', color: 'inherit',
                          }}
                          onMouseEnter={e => e.currentTarget.style.background = 'rgba(184,151,90,0.06)'}
                          onMouseLeave={e => e.currentTarget.style.background = 'var(--bg-card)'}>
                            <ScoreBadge score={b.final_score} size="sm" />
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', fontWeight: 500 }}>
                                  {b.chamber === 'House' ? 'HB' : 'SB'} {b.bill_number}
                                </span>
                                {b.committee_passed && (
                                  <span style={{ fontSize: 9, color: 'var(--teal)', fontFamily: 'var(--font-mono)', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                    <Check size={9} aria-hidden="true" strokeWidth={3} /> CMTE PASS
                                  </span>
                                )}
                                {b.stalled && (
                                  <span style={{ fontSize: 9, color: 'var(--danger)', fontFamily: 'var(--font-mono)', fontWeight: 600 }}>STALLED</span>
                                )}
                              </div>
                              <div style={{ fontSize: 12, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {b.title || 'Bill ' + b.bill_number}
                              </div>
                            </div>
                          </Link>
                        ))}
                        {remainingBills.length > 0 && (
                          <div style={{ height: 6 }} />
                        )}
                      </>
                    )}

                    {/* Full bill list (deduped) */}
                    {remainingBills.slice(0, 50).map(b => (
                      <Link key={b.bill_id} href={'/bill/' + b.bill_id} prefetch={false} style={{
                        display: 'flex', alignItems: 'center', gap: 10,
                        padding: '8px 10px', borderRadius: 6, cursor: 'pointer',
                        background: 'var(--bg-card)', border: '1px solid var(--border)',
                        textDecoration: 'none', color: 'inherit',
                      }}
                      onMouseEnter={e => e.currentTarget.style.background = 'rgba(184,151,90,0.04)'}
                      onMouseLeave={e => e.currentTarget.style.background = 'var(--bg-card)'}>
                        <ScoreBadge score={b.final_score} size="sm" />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span style={{ fontSize: 10, fontFamily: 'var(--font-mono)', color: 'var(--text-muted)', fontWeight: 500 }}>
                              {b.chamber === 'House' ? 'HB' : 'SB'} {b.bill_number}
                            </span>
                            {b.committee_passed && (
                              <span style={{ fontSize: 9, color: 'var(--teal)', fontFamily: 'var(--font-mono)', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 3 }}>
                                <Check size={9} aria-hidden="true" strokeWidth={3} /> CMTE PASS
                              </span>
                            )}
                            {b.stalled && (
                              <span style={{ fontSize: 9, color: 'var(--danger)', fontFamily: 'var(--font-mono)', fontWeight: 600 }}>STALLED</span>
                            )}
                          </div>
                          <div style={{ fontSize: 12, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {b.title || 'Bill ' + b.bill_number}
                          </div>
                        </div>
                      </Link>
                    ))}
                    {remainingBills.length > 50 && (
                      <div style={{ textAlign: 'center', padding: 8, fontSize: 10, color: 'var(--text-faint)', fontFamily: 'var(--font-mono)' }}>
                        Showing top 50 of {remainingBills.length} by score
                      </div>
                    )}
                  </div>
                )}
              </Section>
            )
          })()}

          {/* Announced assignments remain explicitly partial until final rosters publish. */}
          <Section title={committee?.status === 'announced' ? "Announced Assignments" : "Roster"} subtitle={members.length > 0 ? `${members.length} published members` : ''}>
            {committee?.status === 'announced' && <p style={{ fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5, marginBottom: 12 }}>{sessionRoster(SESSION).committeeNotice}</p>}
            {members.length === 0 ? (
              <EmptyCard muted>
                {committee?.status === 'announced'
                  ? 'No assignments for this committee appear in the reviewed announcements yet.'
                  : `No roster records are available for this committee in ${SESSION}.`}
              </EmptyCard>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                {/* Sort: Chair first, then Vice Chair, Ranking, then alphabetical */}
                {[...members].sort((a, b) => {
                  const order = t => {
                    const tl = (t || '').toLowerCase()
                    if (tl.includes('chair') && !tl.includes('vice')) return 0
                    if (tl.includes('vice chair')) return 1
                    if (tl.includes('ranking')) return 2
                    return 3
                  }
                  const d = order(a.title) - order(b.title)
                  return d !== 0 ? d : a.member_name.localeCompare(b.member_name)
                }).map((m, i) => {
                  const isLeadership = (m.title || '').toLowerCase().includes('chair') ||
                    (m.title || '').toLowerCase().includes('ranking')
                  return (
                    <div key={i} style={{
                      display: 'flex', alignItems: 'center', gap: 10,
                      padding: '8px 10px', borderRadius: 6,
                      background: isLeadership ? 'rgba(184,151,90,0.04)' : 'var(--bg-card)',
                      border: '1px solid ' + (isLeadership ? 'rgba(184,151,90,0.15)' : 'var(--border)'),
                    }}>
                      {/* Party dot */}
                      <div style={{
                        width: 8, height: 8, borderRadius: '50%', flexShrink: 0,
                        background: m.party === 'D' ? 'var(--party-d)' : m.party === 'R' ? 'var(--party-r)' : 'var(--text-faint)',
                      }} title={m.party === 'D' ? 'Democrat' : m.party === 'R' ? 'Republican' : ''} />
                      {/* Name */}
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <span style={{
                          fontSize: 13, color: 'var(--text-primary)', fontWeight: isLeadership ? 600 : 400,
                        }}>{m.member_id ? <Link href={`/members?selectedName=${encodeURIComponent(m.member_name)}`} style={{ color: 'inherit' }}>{m.member_name}</Link> : m.member_name}</span>
                        {m.source && <a href={m.source} target="_blank" rel="noopener noreferrer" style={{ display: 'block', fontSize: 10, color: 'var(--text-muted)' }}>Published assignment</a>}
                      </div>
                      {/* Role badge */}
                      {m.title && m.title !== 'Member' && (
                        <span style={{
                          fontSize: 9, padding: '2px 7px', borderRadius: 8, flexShrink: 0,
                          fontFamily: 'var(--font-mono)', fontWeight: 600, letterSpacing: '0.02em',
                          textTransform: 'uppercase',
                          color: (m.title || '').toLowerCase().includes('chair') && !(m.title || '').toLowerCase().includes('vice')
                            ? 'var(--gold)'
                            : 'var(--text-muted)',
                          border: '1px solid ' + (
                            (m.title || '').toLowerCase().includes('chair') && !(m.title || '').toLowerCase().includes('vice')
                              ? 'rgba(184,151,90,0.4)'
                              : 'var(--border)'
                          ),
                        }}>{m.title}</span>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </Section>
        </>
      )}

      {!viewerLoading && !isAnonPublic && <Nav />}
    </div>
  )
}

function Section({ title, subtitle, children, primary }) {
  return (
    <div style={{ padding: '14px 16px 4px' }}>
      <div style={{
        display: 'flex', alignItems: 'baseline', gap: 8, marginBottom: 10,
        paddingBottom: 6, borderBottom: '1px solid var(--border)',
      }}>
        <span style={{
          fontFamily: 'var(--font-display)', fontSize: primary ? 15 : 13, fontWeight: 600,
          color: primary ? 'var(--teal)' : 'var(--gold)', letterSpacing: '0.02em',
        }}>{title}</span>
        {subtitle && <span style={{ fontSize: 10, color: 'var(--text-faint)', fontFamily: 'var(--font-mono)' }}>{subtitle}</span>}
      </div>
      {children}
    </div>
  )
}

function EmptyCard({ children, muted }) {
  return (
    <div style={{
      padding: '16px', textAlign: 'center',
      background: 'var(--bg-card)', border: '1px solid var(--border)',
      borderRadius: 'var(--radius)',
      fontSize: 12, color: muted ? 'var(--text-faint)' : 'var(--text-muted)', lineHeight: 1.5,
    }}>{children}</div>
  )
}
