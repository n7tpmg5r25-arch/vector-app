// Calendar snapshots for the personal app. These files contain public meeting
// details only; they need no server secret, access token, or running local URL.
const WASHINGTON = 'America/Los_Angeles'
const encoder = new TextEncoder()
const washingtonClock = new Intl.DateTimeFormat('en-CA', {
  timeZone: WASHINGTON, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

function escapeText(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
}

// RFC 5545 lines are folded at 75 octets, without splitting UTF-8 characters.
function foldLine(line) {
  let output = ''
  let octets = 0
  for (const character of line) {
    const size = encoder.encode(character).length
    if (octets + size > 75) {
      output += '\r\n '
      octets = 1
    }
    output += character
    octets += size
  }
  return output
}

function dateValue(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date : null
}

function washingtonParts(timestamp) {
  const parts = Object.fromEntries(washingtonClock.formatToParts(new Date(timestamp))
    .filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]))
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second)
}

function meetingInstant(date, time) {
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?$/.test(time)) {
    throw new Error('A meeting has an unreadable start time. Refresh the calendar and try again.')
  }
  const [hours, minutes, seconds = '0'] = time.split(':')
  const clock = date.getTime() + (Number(hours) * 3600 + Number(minutes) * 60 + Math.floor(Number(seconds))) * 1000
  // Ask the timezone database for the offsets either side of this date. This
  // handles winter/summer and rejects ambiguous or nonexistent DST times.
  const offsets = new Set([-36, 0, 36].map(hoursFromDate => {
    const probe = clock + hoursFromDate * 3600000
    return washingtonParts(probe) - probe
  }))
  const matches = [...offsets].map(offset => clock - offset)
    .filter(candidate => washingtonParts(candidate) === clock)
  if (matches.length !== 1) {
    throw new Error('A meeting start time falls at a daylight-saving clock change. Check the official schedule before exporting.')
  }
  return new Date(matches[0])
}

function timestamp(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')
}

/** Build a selected-session snapshot from loadHearingsData().hearings. */
export function createHearingsCalendar(hearings, {
  session,
  calendarName = 'Vector WA — Hearings',
  now = new Date(),
} = {}) {
  if (!/^\d{4}-\d{4}$/.test(session || '') || !Number.isFinite(now.getTime())) {
    throw new Error('Choose a legislative session before exporting its calendar.')
  }
  const today = now.toLocaleDateString('en-CA', { timeZone: WASHINGTON })
  const events = []
  const seen = new Set()
  for (const hearing of hearings || []) {
    const bill = hearing?.bills
    if (!hearing?.id || !hearing.bill_id || !bill || bill.bill_id !== hearing.bill_id ||
        hearing.session !== session || bill.session !== session) continue
    if (seen.has(hearing.id)) continue
    const date = dateValue(hearing.hearing_date)
    if (!date) throw new Error('A meeting has an unreadable date. Refresh the calendar and try again.')
    if (hearing.hearing_date < today) continue

    const start = hearing.hearing_time ? meetingInstant(date, hearing.hearing_time) : null
    if (start && start < now) continue
    seen.add(hearing.id)
    const label = `${bill.chamber === 'House' ? 'HB' : bill.chamber === 'Senate' ? 'SB' : 'Bill'} ${bill.bill_number}`
    const url = `https://app.leg.wa.gov/billsummary?BillNumber=${encodeURIComponent(bill.bill_number)}&Year=${session.slice(0, 4)}`
    const description = [bill.title, hearing.committee_name && `Committee: ${hearing.committee_name}`,
      `Session: ${session}`, 'Schedule snapshot — check the Legislature for changes.', url].filter(Boolean).join('\n')
    const lines = [
      'BEGIN:VEVENT',
      `UID:meeting-${encodeURIComponent(hearing.id)}@vectorwa.com`,
      `DTSTAMP:${timestamp(now)}`,
    ]
    if (start) {
      lines.push(`DTSTART:${timestamp(start)}`)
      // The source provides no end time. Do not invent a meeting duration.
    } else {
      lines.push(`DTSTART;VALUE=DATE:${hearing.hearing_date.replace(/-/g, '')}`)
      date.setUTCDate(date.getUTCDate() + 1)
      lines.push(`DTEND;VALUE=DATE:${date.toISOString().slice(0, 10).replace(/-/g, '')}`)
    }
    lines.push(`SUMMARY:${escapeText(`WA Hearing: ${label}`)}`, `DESCRIPTION:${escapeText(description)}`)
    if (hearing.location) lines.push(`LOCATION:${escapeText(hearing.location)}`)
    lines.push(`URL:${url}`, 'END:VEVENT')
    events.push(lines)
  }
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Vector WA//Personal Calendar//EN',
    'CALSCALE:GREGORIAN', `X-WR-CALNAME:${escapeText(calendarName)}`, ...events.flat(), 'END:VCALENDAR']
  return { content: lines.map(foldLine).join('\r\n') + '\r\n', eventCount: events.length }
}

export function downloadCalendarFile(content, filename) {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/calendar;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  // Give the native save dialog time to attach to the blob download.
  setTimeout(() => URL.revokeObjectURL(url), 60000)
}
