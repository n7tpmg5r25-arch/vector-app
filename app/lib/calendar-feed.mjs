import { loadHearingsData } from './hearings-data.mjs'
import { createHearingsCalendar } from './calendar-export.mjs'

const privateHeaders = { 'Cache-Control': 'private, no-store', 'Vary': 'Authorization' }
const reply = (body, status, headers = {}) => new Response(body, { status, headers: { ...privateHeaders, ...headers } })

// Calendar clients have no browser cookies. Verify their token, then retain
// its RLS scope for every query; a service key is neither needed nor accepted.
export async function calendarFeed(request, {
  createClient, url, publicKey, session, allowedSessions, watchedOnly = false,
  now = new Date(), loadHearings = loadHearingsData,
}) {
  const params = new URL(request.url).searchParams
  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || params.get('token')
  if (!token) return reply('Missing calendar access token', 401)
  const selectedSession = params.get('session') || session
  if (!allowedSessions.includes(selectedSession)) return reply('Unknown legislative session', 400)
  if (!url || !publicKey) return reply('Calendar service is unavailable', 503)
  try {
    const db = createClient(url, publicKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    })
    const { data, error } = await db.auth.getUser(token)
    if (error || !data?.user) return reply('Invalid or expired calendar access token', 401)
    let watchedIds = null
    if (watchedOnly) {
      watchedIds = new Set()
      for (let offset = 0; ; offset += 1000) {
        const page = await db.from('tracked_bills').select('bill_id')
          .eq('user_id', data.user.id).is('client_id', null)
          .order('bill_id').range(offset, offset + 999)
        if (page.error || !Array.isArray(page.data)) throw new Error('Watchlist unavailable')
        for (const row of page.data) watchedIds.add(row.bill_id)
        if (page.data.length < 1000) break
      }
    }
    const { hearings } = await loadHearings(db, selectedSession, now)
    const selected = watchedIds ? hearings.filter(h => watchedIds.has(h.bill_id)) : hearings
    const { content } = createHearingsCalendar(selected, {
      session: selectedSession, now,
      calendarName: watchedOnly ? 'Vector WA — My Watchlist Hearings' : 'Vector WA — All Hearings',
    })
    return reply(content, 200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `inline; filename="${watchedOnly ? 'watchlist' : 'hearings'}.ics"`,
    })
  } catch {
    // Never turn a failed source query into a successful empty subscription.
    return reply('Calendar data is temporarily unavailable. Please retry.', 503)
  }
}
