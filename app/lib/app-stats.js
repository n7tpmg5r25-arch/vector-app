import { withVerifiedBills } from './source-test-bills.cjs'
/**
 * App-wide statistical aggregates.
 *
 * Single source of truth for cross-biennium bill counts that appear in
 * prose on the methodology page, the PDF brief, and anywhere else a
 * specific "N bills across X biennia" citation would otherwise drift.
 *
 * Queries are live — no hardcoded numbers. If a query fails the caller
 * should fall back to a baked-in constant that matches the engine
 * calibration cohort (historically N=8,062, the scoreBill() calibration
 * cohort as of the 2025-26 biennium).
 *
 * Calibration constants (G5 frozen):
 *  - CALIBRATION_LAW_FALLBACK = 2155 (total LAW outcomes across the
 *    calibration cohort; sum of HIGH/MOD/LOW/VERY-LOW law counts in
 *    methodology CALIBRATION_FALLBACK). Frozen until the post-2027
 *    session calibration refresh — see Universal guardrails §G5.
 */

export const CALIBRATION_SESSIONS = Object.freeze(['2021-2022', '2023-2024', '2025-2026'])

/**
 * Total LAW outcomes across the engine calibration cohort
 * (Phase 7D.3 — April 12, 2026 — 8,062 bills-only across 3 bienniums).
 * Frozen literal per G5; do not modernize until the Jan 2028 recalibration.
 */
export const CALIBRATION_LAW_FALLBACK = 2155

/**
 * Count of "bills" (legislation_type = 'bill', which excludes resolutions
 * and memorials — matches the cohort used to calibrate scoreBill()) across
 * the supplied sessions. Runs one count query per session in parallel so
 * we also get a per-biennium breakdown for prose.
 *
 * @param {import('@supabase/supabase-js').SupabaseClient} sb
 * @param {string[]} [sessions] — defaults to the three frozen calibration biennia
 * @returns {Promise<{
 *   total: number,
 *   bySession: Record<string, number>,
 *   biennia: string[],            // sessions that returned a count (oldest first)
 *   computedAt: Date,
 *   ok: boolean,                   // true if every per-session query succeeded
 * }>}
 */
export async function fetchTotalScoredBills(sb, sessions) {
  const list = sessions && sessions.length ? sessions : CALIBRATION_SESSIONS

  const results = await Promise.all(
    list.map(async (session) => {
      const { count, error } = await withVerifiedBills(sb
        .from('bills')
        .select('bill_id', { count: 'exact', head: true }))
        .eq('session', session)
        .eq('legislation_type', 'bill')
      return { session, count, error }
    })
  )

  const bySession = {}
  let total = 0
  let ok = true
  for (const r of results) {
    if (r.error || r.count == null) { ok = false; continue }
    bySession[r.session] = r.count
    total += r.count
  }

  // Oldest-first list of sessions that returned data — matches the
  // "2021-22, 2023-24, 2025-26" prose ordering used in the methodology page.
  const biennia = Object.keys(bySession).sort()

  return { total, bySession, biennia, computedAt: new Date(), ok }
}

/** Category averages for the viewed session, over scored bills only.
 *  The legacy interim_intelligence view has no session column. Page the public
 *  bill rows so a full biennium is not silently truncated at the API row cap.
 *  A failed page invalidates the entire result rather than displaying a partial
 *  average. Return the same data/error shape as the other dashboard queries. */
export async function fetchSessionIssueHeat(sb, session) {
  const pageSize = 1000
  const categories = new Map()
  try {
    if (!/^\d{4}-\d{4}$/.test(session || '')) throw new Error('A session is required for issue heat.')
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await withVerifiedBills(sb.from('bills')
        .select('category, final_score'))
        .eq('session', session)
        .eq('legislation_type', 'bill')
        .not('final_score', 'is', null)
        .not('category', 'is', null)
        .neq('category', 'Other')
        .order('bill_id', { ascending: true })
        .range(offset, offset + pageSize - 1)
      if (error) throw error
      if (!Array.isArray(data)) throw new Error('Issue heat data is unavailable.')
      for (const bill of data) {
        if (!bill.category || bill.category === 'Other' || !Number.isFinite(bill.final_score)) continue
        const category = categories.get(bill.category) || { category: bill.category, total_bills: 0, total_score: 0 }
        category.total_bills += 1
        category.total_score += bill.final_score
        categories.set(bill.category, category)
      }
      if (data.length < pageSize) break
    }
    const data = [...categories.values()]
      .map(({ category, total_bills, total_score }) => ({ category, total_bills, avg_score: total_score / total_bills }))
      .sort((a, b) => b.avg_score - a.avg_score || a.category.localeCompare(b.category))
    return { data, error: null }
  } catch (error) {
    return { data: null, error }
  }
}

/**
 * Format a biennium string like '2021-2022' as '2021-22' for prose.
 */
export function shortBiennium(session) {
  if (typeof session !== 'string') return ''
  const parts = session.split('-')
  if (parts.length !== 2) return session
  return `${parts[0]}-${parts[1].slice(2)}`
}

/**
 * Join a biennium list as "2021-22, 2023-24, and 2025-26" (Oxford comma).
 */
export function joinBiennia(sessions) {
  if (!sessions || !sessions.length) return ''
  const shorts = sessions.map(shortBiennium)
  if (shorts.length === 1) return shorts[0]
  if (shorts.length === 2) return `${shorts[0]} and ${shorts[1]}`
  return `${shorts.slice(0, -1).join(', ')}, and ${shorts[shorts.length - 1]}`
}

/**
 * Format a Date as "3:42 PM on April 22, 2026" for the
 * "Recalculated: ..." stamp on the methodology page.
 */
export function formatRecalculatedStamp(date) {
  if (!(date instanceof Date) || isNaN(date.getTime())) return ''
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  const day = date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })
  return `${time} on ${day}`
}
