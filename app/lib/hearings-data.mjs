import { withVerifiedBills, isPlaceholderBill } from './source-test-bills.cjs'
// The importer owns committee_meetings and meeting_agenda_items. A work
// session without a linked bill belongs on the committee calendar instead.
export async function loadHearingsData(supabase, session, now = new Date()) {
  const today = now.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' })
  const [meetingsResult, billsResult] = await Promise.all([
    supabase
      .from('committee_meetings')
      .select(`
        id, committee_name, session, meeting_date, meeting_time, location,
        meeting_agenda_items(
          id, bill_id,
          bills(bill_id, bill_number, title, final_score, chamber, committee_name, stage, session)
        )
      `)
      .eq('session', session)
      .gte('meeting_date', today)
      .order('meeting_date', { ascending: true })
      .order('meeting_time', { ascending: true })
      .limit(300),
    withVerifiedBills(supabase
      .from('bills')
      .select('bill_id, bill_number, title, final_score, stage, chamber, committee_name, hearing_date, has_public_hearing, committee_passed, prime_sponsor, prime_party'))
      .eq('session', session)
      .eq('has_public_hearing', true)
      .not('hearing_date', 'is', null)
      .order('final_score', { ascending: false })
      .limit(200),
  ])

  if (meetingsResult.error) throw new Error(`Could not load scheduled hearings: ${meetingsResult.error.message}`)
  if (billsResult.error) throw new Error(`Could not load bill hearings: ${billsResult.error.message}`)

  const hearings = []
  const seen = new Set()
  for (const meeting of meetingsResult.data || []) {
    if (meeting.session !== session || !meeting.meeting_date || meeting.meeting_date < today) continue
    for (const item of meeting.meeting_agenda_items || []) {
      const bill = item.bills
      if (!item.bill_id || !bill || isPlaceholderBill(bill) || bill.bill_id !== item.bill_id || bill.session !== session) continue
      const id = `${meeting.id}:${bill.bill_id}`
      if (seen.has(id)) continue
      seen.add(id)
      hearings.push({
        id,
        bill_id: bill.bill_id,
        bills: bill,
        committee_name: meeting.committee_name,
        hearing_date: meeting.meeting_date,
        hearing_time: meeting.meeting_time,
        location: meeting.location,
        session: meeting.session,
      })
    }
  }
  return { hearings, billHearings: (billsResult.data || []).filter(bill => !isPlaceholderBill(bill)) }
}

export function selectScheduledHearings(hearings, { chamber = 'All', watchedOnly = false, watchedIds = new Set() } = {}) {
  return hearings.filter(hearing =>
    (chamber === 'All' || hearing.bills.chamber === chamber) &&
    (!watchedOnly || watchedIds.has(hearing.bill_id))
  )
}

export function formatHearingDate(value) {
  if (!value) return '—'
  // A database DATE is a Washington calendar day, not a UTC instant.
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value)
  const date = new Date(dateOnly ? `${value}T00:00:00Z` : value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
    ...(dateOnly ? { timeZone: 'UTC' } : {}),
  })
}
