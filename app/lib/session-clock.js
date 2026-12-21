/**
 * Vector | WA — cockpit session clock (DASH-1).
 *
 * Pure compute off session-config.js. No scoreBill(), no queries, no I/O.
 * Answers two glance questions for the dashboard chrome: "how far into the
 * session are we?" and "what's the next statutory cutoff?"
 *
 * WA regular sessions convene the 2nd Monday of January (Const. Art II §12).
 * Odd years are 105-day long sessions; even years are 60-day short sessions.
 * Deriving the annual session window here (rather than from the biennium-wide
 * BIENNIUMS start/end) keeps "Day X / Y" honest across both session types.
 */
import {
  getCurrentBiennium,
  getWashingtonDate,
  getAnnualSessionWindow,
  getSessionCutoffs,
  bienniumShortLabel,
  daysUntil,
} from './session-config'

/**
 * @returns {{
 *   inSession: boolean,
 *   day: number|null,
 *   total: number,
 *   pct: number,
 *   label: string,
 *   sessionLabel: string,
 *   nextCutoff: {label:string, daysLeft:number, dateFormatted:string}|null,
 *   daysToNextSession: number
 * }}
 */
export function getSessionClock(now = new Date()) {
  const today = getWashingtonDate(now)
  const year = Number(today.slice(0, 4))
  const { start, end, total } = getAnnualSessionWindow(year)
  const inSession = today >= start && today <= end

  const sessionLabel = bienniumShortLabel(getCurrentBiennium(now)?.session || '')
  const upcoming = getSessionCutoffs(now).filter((c) => !c.passed)
  const nextCutoff = inSession && upcoming.length ? upcoming[0] : null

  if (inSession) {
    const day = (Date.parse(today) - Date.parse(start)) / 86400000 + 1
    return {
      inSession: true,
      day,
      total,
      pct: Math.max(0, Math.min(1, day / total)),
      label: `Day ${day} / ${total}`,
      sessionLabel,
      nextCutoff,
      daysToNextSession: 0,
    }
  }

  // Not in session — count down to the next convening (this year's 2nd Monday
  // if it's still ahead, otherwise next year's).
  const nextConvene = today < start ? start : getAnnualSessionWindow(year + 1).start
  const daysToNextSession = daysUntil(nextConvene, now)
  return {
    inSession: false,
    day: null,
    total,
    pct: 0,
    label: daysToNextSession <= 60 ? `Pre-session · ${daysToNextSession}d` : 'Interim',
    sessionLabel,
    nextCutoff: null,
    daysToNextSession,
  }
}
