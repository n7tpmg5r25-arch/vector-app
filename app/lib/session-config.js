/**
 * Shared session calendar for Vector | WA
 * Central source of truth for all session dates and interim logic.
 * Update this file when a new biennium begins.
 */

import BIENNIUMS from './session-calendar.json'

const washingtonFormatter = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
})

/** Washington's calendar date, independent of the browser/server time zone. */
export function getWashingtonDate(now = new Date()) {
  const parts = Object.fromEntries(washingtonFormatter.formatToParts(now).map(p => [p.type, p.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

// Date-only arithmetic uses UTC as a calendar-day index, not a local instant.
const calendarDay = date => Date.parse(`${date}T00:00:00Z`) / 86400000
const annualWindows = biennium => Object.values(biennium.years || {}).sort((a, b) => a.start.localeCompare(b.start))

/** Published annual window, or the constitutional regular-session estimate. */
export function getAnnualSessionWindow(year) {
  const configured = BIENNIUMS.find(b => b.years?.[year])?.years[year]
  if (configured) return { ...configured, total: calendarDay(configured.end) - calendarDay(configured.start) + 1 }
  const januaryFirst = new Date(Date.UTC(year, 0, 1))
  const secondMonday = 8 + ((8 - januaryFirst.getUTCDay()) % 7)
  const start = new Date(Date.UTC(year, 0, secondMonday))
  const total = year % 2 === 1 ? 105 : 60
  return {
    start: start.toISOString().slice(0, 10),
    end: new Date(start.getTime() + (total - 1) * 86400000).toISOString().slice(0, 10),
    total, estimated: true,
  }
}

// -- Biennium definitions --------------------------------
// Each entry: { session, start, end, prefilingOpens }
// Stored in session-calendar.json so Node sync jobs use these same dates.
// Future annual cutoff dates retain their existing estimates until confirmed.

// Historical biennia with bill data in the warehouse (pre-BIENNIUMS
// sessions -- kept in a separate array because they're read-only and
// don't need cutoff tables / prefile dates). Update when a session
// ages out of BIENNIUMS into history.
const HISTORICAL_SESSIONS = ['2023-2024', '2021-2022']

// -- Roll-call vote data coverage ------------------------
// Vote data ingestion (roll_calls + member_votes) began with the 2025-2026
// biennium under Thread 6 (2026-04-25). Sessions before this exist in the
// warehouse for bills + sponsorship + committee data, but member-level
// roll-call votes are not available. Update this constant if historical
// roll-call backfill ever ships. Centralizing it here means UI surfaces
// (VoteHistoryTable empty states, methodology footnotes) auto-route the
// right copy without per-page edits when bienniums roll forward (D6).
//
// Thread 31 (2026-04-27).
export const VOTE_DATA_FIRST_SESSION = '2025-2026'

/** True if the given session string has roll-call vote data in the
 *  warehouse. Returns true for 'all' (the all-sessions union always
 *  includes the covered window). String-year compare on the YYYY prefix
 *  is safe for the YYYY-YYYY format used throughout BIENNIUMS +
 *  HISTORICAL_SESSIONS. */
export function hasRollCallData(session) {
  if (!session) return true
  if (session === 'all') return true
  const sessionFirstYear = parseInt(String(session).slice(0, 4), 10)
  const cutoffFirstYear  = parseInt(VOTE_DATA_FIRST_SESSION.slice(0, 4), 10)
  if (Number.isNaN(sessionFirstYear) || Number.isNaN(cutoffFirstYear)) return true
  return sessionFirstYear >= cutoffFirstYear
}

// -- Derived helpers -------------------------------------

/** Current biennium session string, e.g. '2025-2026' or '2027-2028'
 *  Switches to the next biennium when pre-filing opens (on the published date),
 *  NOT when the January session starts. Pre-filing is when lobbyists
 *  begin scanning new bills -- the app should default to the new session
 *  as soon as there's something to see. */
export function getCurrentSession(now = new Date()) {
  const today = getWashingtonDate(now)
  // Walk backwards; first biennium whose pre-filing date (or start) <= today wins
  for (let i = BIENNIUMS.length - 1; i >= 0; i--) {
    const trigger = BIENNIUMS[i].prefilingOpens || BIENNIUMS[i].start
    if (today >= trigger) return BIENNIUMS[i].session
  }
  return BIENNIUMS[0].session
}

/** Next biennium entry (the one after the current session) */
export function getNextBiennium(now = new Date()) {
  const cur = getCurrentSession(now)
  const idx = BIENNIUMS.findIndex(b => b.session === cur)
  return BIENNIUMS[idx + 1] || BIENNIUMS[idx]
}

/** Current biennium entry */
export function getCurrentBiennium(now = new Date()) {
  const cur = getCurrentSession(now)
  return BIENNIUMS.find(b => b.session === cur) || BIENNIUMS[0]
}

/** All sessions with bill data (current + historical), newest first.
 *  Future biennia are filtered out until prefiling has opened, so
 *  session pickers don't advertise an empty session before the published opening
 *  of the rollover year. Single source of truth -- replaces the
 *  `const SESSIONS = ['2025-2026', '2023-2024', '2021-2022']`
 *  arrays that used to live in page files. */
export function getAllSessions(now = new Date()) {
  const today = getWashingtonDate(now)
  const visibleBienniums = BIENNIUMS
    .filter(b => today >= (b.prefilingOpens || b.start))
    .map(b => b.session)
    .reverse() // newest first
  return [...visibleBienniums, ...HISTORICAL_SESSIONS]
}

/** True after an annual session ends, until the next annual session starts.
 *  Prefiling for a new biennium is separate: its new bills are not carryovers. */
export function isInterimPeriod(now = new Date()) {
  const biennium = getCurrentBiennium(now)
  const today = getWashingtonDate(now)
  const windows = annualWindows(biennium)
  const started = windows.filter(year => year.start <= today).at(-1)
  return !!started && today > started.end
}

/** True when the legislature is past the final sine die of the current
 *  biennium. Unlike isInterimPeriod(), the break between its two annual
 *  sessions is not a biennium close.
 *
 *  Use this to distinguish:
 *    - Intra-biennium interim (long-session sine die -> short-session
 *      start) -- bills genuinely carry over within the biennium.
 *    - Post-biennium-close interim (short-session sine die -> next
 *      biennium prefiling) -- bills die unless reintroduced.
 *
 *  Thread 18 (2026-04-26).
 */
export function isPostBienniumClose(now = new Date()) {
  const b = getCurrentBiennium(now)
  if (!b || !b.end) return false
  return getWashingtonDate(now) > b.end
}

/** Most recent session whose sine die has passed. Used by interim-aware
 *  surfaces (BillsMovingWidget, PublicHome interim outcomes tile) to
 *  anchor "what just happened" framing without hardcoding a literal like
 *  '2025-2026'. As BIENNIUMS rolls forward, this rolls with it.
 *
 *  Logic:
 *    - If the current biennium is post-sine-die (isPostBienniumClose),
 *      IT is the most recent closed session.
 *    - Otherwise the current biennium is active or in prefile, and the
 *      most recent closed is the next-most-recent in getAllSessions.
 *
 *  Edge case: returns null when getAllSessions is empty. In practice WA
 *  Vector's HISTORICAL_SESSIONS guarantees at least one closed session,
 *  so callers can assume non-null.
 *
 *  Thread 24 (2026-04-26).
 */
export function getMostRecentClosedSession(now = new Date()) {
  const all = getAllSessions(now)
  if (all.length === 0) return null
  if (isPostBienniumClose(now)) return getCurrentSession(now)
  const cur = getCurrentSession(now)
  for (const s of all) {
    if (s !== cur) return s
  }
  return null
}

/** All sessions whose sine die has passed, newest first.
 *
 *  Used by the BillsMovingWidget interim sine-die-snapshot toggle and
 *  the funnel/categories panel to populate session-scoped queries
 *  dynamically. Replaces the static
 *    const CLOSED_SESSIONS = ['2025-2026', '2023-2024', '2021-2022']
 *  literal that would have stale-out at every biennium close.
 *
 *  Includes the current biennium when it has post-sine-died (i.e., when
 *  isPostBienniumClose returns true). Excludes it during active-session
 *  and prefile windows.
 *
 *  Thread 24 (2026-04-26).
 */
export function getClosedSessions(now = new Date()) {
  const all = getAllSessions(now)
  if (isPostBienniumClose(now)) return all
  const cur = getCurrentSession(now)
  return all.filter((s) => s !== cur)
}

/** Key session cutoff milestones for the current biennium.
 *  Returns an array of `{ label, date, dateFormatted, passed, daysLeft }`
 *  -- callers typically do `.filter(c => !c.passed)` to get upcoming ones.
 *  Returns `[]` when we don't have cutoff data for the current biennium
 *  (e.g., a future biennium whose calendar hasn't been filed yet).
 *
 *  Reshaped 2026-04-22 (DATA_FRESHNESS #33). Previously returned a plain
 *  object `{ policyCutoff, fiscalCutoff, ... }` that never matched the
 *  array-shape three call sites in generate-pdf were using. Only
 *  consumers of this function were in generate-pdf; the object-shape
 *  had no real readers. */
export function getSessionCutoffs(now = new Date()) {
  const b = getCurrentBiennium(now)
  const today = getWashingtonDate(now)
  // After the long session, show the coming short session's published dates.
  const annual = annualWindows(b).find(year => year.end >= today)
  if (!annual) return []
  const raw = [
    ['Policy Cutoff', annual.committee], ['Fiscal Cutoff', annual.fiscal],
    ['House of Origin Cutoff', annual.floor],
    ['Opposite Policy Cutoff', annual.opposite],
    ['Opposite Fiscal Cutoff', annual.oppositeFiscal],
    ['Opposite House Cutoff', annual.oppositeFloor],
  ].filter(([, date]) => date)
  // Estimates for an unpublished year are not official deadlines.
  if (annual.estimated && !annual.source) return []
  return raw.map(([label, date]) => ({
    label: label + (annual.status === 'draft' ? ' (draft)' : ''), date,
    estimated: !!annual.estimated, source: annual.source || null,
    dateFormatted: formatSessionDate(date), passed: date < today,
    daysLeft: daysUntil(date, now),
  }))
}

/** Calendar-day difference in Washington, including daylight-saving changes. */
export function daysUntil(dateStr, now = new Date()) {
  return Math.max(0, calendarDay(dateStr) - calendarDay(getWashingtonDate(now)))
}

/** Format a date string as "January 11, 2027" (timezone-safe).
 *  Returns "session dates TBD" when dateStr is null/undefined/malformed --
 *  prevents crashes on interim pages when a future biennium hasn't yet
 *  been populated in BIENNIUMS. */
export function formatSessionDate(dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return 'session dates TBD'
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return 'session dates TBD'
  const dt = new Date(`${dateStr}T00:00:00Z`)
  if (!Number.isFinite(dt.getTime()) || dt.toISOString().slice(0, 10) !== dateStr) return 'session dates TBD'
  return dt.toLocaleDateString('en-US', {
    timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric',
  })
}

/** Short biennium label for display: '2025-2026' -> '2025-26'. */
export function bienniumShortLabel(session) {
  if (!session || typeof session !== 'string') return ''
  const parts = session.split('-')
  if (parts.length !== 2) return session
  return `${parts[0]}-${parts[1].slice(-2)}`
}

/** Day-of-session counter (1-indexed) for the current biennium, or null
 *  when not in active session. */
export function dayOfSessionOrNull(now = new Date()) {
  const b = getCurrentBiennium(now)
  const today = getWashingtonDate(now)
  const annual = annualWindows(b).find(year => today >= year.start && today <= year.end)
  if (!annual) return null
  return calendarDay(today) - calendarDay(annual.start) + 1
}

// -- Convenience constants (for the current cycle) -------
export const SESSION_CONFIG = {
  get current()       { return getCurrentSession() },
  get isInterim()     { return isInterimPeriod() },
  get nextBiennium()  { return getNextBiennium() },
  get currentBiennium() { return getCurrentBiennium() },
}
