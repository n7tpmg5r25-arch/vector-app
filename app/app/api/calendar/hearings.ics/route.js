import { createClient } from '@supabase/supabase-js'
import { calendarFeed } from '../../../../lib/calendar-feed.mjs'
import { getCurrentSession, getAllSessions } from '../../../../lib/session-config'

export const dynamic = 'force-dynamic'

export async function GET(request) {
  return calendarFeed(request, {
    createClient,
    url: process.env.NEXT_PUBLIC_SUPABASE_URL,
    publicKey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    session: getCurrentSession(),
    allowedSessions: getAllSessions(),
    watchedOnly: false,
  })
}
