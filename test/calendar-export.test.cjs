const test = require('node:test')
const assert = require('node:assert/strict')
const calendar = import('../app/lib/calendar-export.mjs')
const session = '2027-2028'
const now = new Date('2027-01-10T20:00:00Z')
const meeting = (overrides = {}) => ({
  id: '7:HB-1001', bill_id: 'HB-1001', session,
  hearing_date: '2027-01-12', hearing_time: '10:30:00',
  committee_name: 'Education', location: 'Hearing Room A',
  bills: { bill_id: 'HB-1001', session, bill_number: '1001', chamber: 'House', title: 'School funding' },
  ...overrides,
})

test('calendar snapshots preserve actual Washington times and locations without invented end times', async () => {
  const { createHearingsCalendar } = await calendar
  const winter = createHearingsCalendar([meeting()], { session, now })
  assert.equal(winter.eventCount, 1)
  assert.match(winter.content, /DTSTART:20270112T183000Z\r\n/)
  assert.match(winter.content, /LOCATION:Hearing Room A\r\n/)
  assert.doesNotMatch(winter.content, /DTEND|127\.0\.0\.1|token=/)
  const summer = createHearingsCalendar([meeting({ hearing_date: '2027-06-02' })], { session, now })
  assert.match(summer.content, /DTSTART:20270602T173000Z\r\n/)
})

test('date-only exports use an exclusive next-day end across year boundaries', async () => {
  const { createHearingsCalendar } = await calendar
  const result = createHearingsCalendar([meeting({ hearing_date: '2027-12-31', hearing_time: null, location: null })], { session, now })
  assert.match(result.content, /DTSTART;VALUE=DATE:20271231\r\nDTEND;VALUE=DATE:20280101/)
  assert.doesNotMatch(result.content, /LOCATION:/)
})

test('snapshots deduplicate meetings and exclude other sessions, mismatched bills, and elapsed starts', async () => {
  const { createHearingsCalendar } = await calendar
  const result = createHearingsCalendar([
    meeting(), meeting(),
    meeting({ id: '8:HB-1001', hearing_date: '2027-01-13' }),
    meeting({ id: 'old', session: '2025-2026' }),
    meeting({ id: 'wrong-bill', bill_id: 'HB-1002' }),
    meeting({ id: 'yesterday', hearing_date: '2027-01-09' }),
    meeting({ id: 'earlier-today', hearing_date: '2027-01-10', hearing_time: '09:00:00' }),
  ], { session, now })
  assert.equal(result.eventCount, 2)
  assert.equal((result.content.match(/BEGIN:VEVENT/g) || []).length, 2)
})

test('calendar text cannot inject properties and UTF-8 lines stay within 75 octets', async () => {
  const { createHearingsCalendar } = await calendar
  const entry = meeting({ committee_name: 'A; B, C', location: 'Room\r\nBEGIN:VEVENT', bills: { ...meeting().bills, title: 'École 🌲 '.repeat(30) } })
  const result = createHearingsCalendar([entry], { session, now })
  assert.equal((result.content.match(/\r\nBEGIN:VEVENT\r\n/g) || []).length, 1)
  assert.match(result.content, /LOCATION:Room\\nBEGIN:VEVENT/)
  assert.match(result.content.replace(/\r\n /g, ''), /Committee: A\\; B\\, C/)
  for (const line of result.content.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75)
  assert.ok(result.content.replace(/\r\n /g, '').includes('École 🌲 '.repeat(30).trim()))
})

test('bad dates and ambiguous daylight-saving clock times fail rather than inventing events', async () => {
  const { createHearingsCalendar } = await calendar
  for (const input of [
    meeting({ hearing_date: '2027-02-30' }),
    meeting({ hearing_time: '25:00:00' }),
    meeting({ hearing_date: '2027-03-14', hearing_time: '02:30:00' }),
    meeting({ hearing_date: '2027-11-07', hearing_time: '01:30:00' }),
  ]) assert.throws(() => createHearingsCalendar([input], { session, now }), /unreadable|daylight-saving/)
})

test('an empty filtered schedule is explicitly reported to the calling page', async () => {
  const { createHearingsCalendar } = await calendar
  const result = createHearingsCalendar([], { session, now })
  assert.equal(result.eventCount, 0)
  assert.doesNotMatch(result.content, /BEGIN:VEVENT/)
})
