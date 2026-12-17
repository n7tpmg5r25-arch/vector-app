const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

// Next resolves extensionless imports and JSON; load the same source in Node
// with those two specifiers resolved, without changing its implementation.
const lib = path.join(__dirname, '../app/lib')
const moduleUrl = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
const configUrl = moduleUrl(fs.readFileSync(path.join(lib, 'session-config.js'), 'utf8')
  .replace("import BIENNIUMS from './session-calendar.json'", `const BIENNIUMS = ${fs.readFileSync(path.join(lib, 'session-calendar.json'), 'utf8')}`))
const clockUrl = moduleUrl(fs.readFileSync(path.join(lib, 'session-clock.js'), 'utf8')
  .replace("from './session-config'", `from '${configUrl}'`))
const modules = Promise.all([import(configUrl), import(clockUrl)])
const at = instant => new Date(instant)

test('prefiling switches every session helper at Pacific midnight on December 7', async () => {
  const [config] = await modules
  const before = at('2026-12-07T07:59:59Z')
  const after = at('2026-12-07T08:00:00Z')
  assert.equal(config.getCurrentSession(before), '2025-2026')
  assert.equal(config.getAllSessions(before)[0], '2025-2026')
  assert.equal(config.getNextBiennium(before).session, '2027-2028')
  assert.equal(config.getCurrentSession(after), '2027-2028')
  assert.equal(config.getAllSessions(after)[0], '2027-2028')
  assert.equal(config.getCurrentBiennium(after).session, '2027-2028')
  assert.equal(config.isInterimPeriod(before), true)
  assert.equal(config.isInterimPeriod(after), false, 'new prefile bills must not be treated as carryovers')
  assert.equal(config.getMostRecentClosedSession(after), '2025-2026')
})

test('2027 session starts at Pacific midnight and has 105 calendar days', async () => {
  const [config, { getSessionClock }] = await modules
  const before = at('2027-01-11T07:59:59Z')
  const start = at('2027-01-11T08:00:00Z')
  assert.equal(getSessionClock(before).inSession, false)
  assert.equal(getSessionClock(before).daysToNextSession, 1)
  assert.equal(config.dayOfSessionOrNull(before), null)
  assert.equal(getSessionClock(start).label, 'Day 1 / 105')
  assert.equal(getSessionClock(start).sessionLabel, '2027-28')
  assert.equal(config.dayOfSessionOrNull(start), 1)
  const finalMinute = at('2027-04-26T06:59:59Z')
  assert.equal(getSessionClock(finalMinute).label, 'Day 105 / 105')
  assert.equal(getSessionClock(finalMinute).pct, 1)
  assert.equal(config.isInterimPeriod(finalMinute), false)
  assert.equal(getSessionClock(at('2027-04-26T07:00:00Z')).inSession, false)
  assert.equal(config.isInterimPeriod(at('2027-04-26T07:00:00Z')), true)
})

test('spring DST does not delay the session day by one hour', async () => {
  const [config, { getSessionClock }] = await modules
  for (const [instant, expectedDay] of [
    ['2027-03-14T09:59:59Z', 63],
    ['2027-03-14T10:00:00Z', 63],
    ['2027-03-15T06:59:59Z', 63],
    ['2027-03-15T07:00:00Z', 64],
  ]) {
    assert.equal(getSessionClock(at(instant)).day, expectedDay, instant)
    assert.equal(config.dayOfSessionOrNull(at(instant)), expectedDay, instant)
  }
})

test('the second annual session resets to day one and ends after 60 days in leap year 2028', async () => {
  const [config, { getSessionClock }] = await modules
  assert.equal(config.isInterimPeriod(at('2028-01-10T07:59:59Z')), true)
  const start = at('2028-01-10T08:00:00Z')
  assert.equal(config.isInterimPeriod(start), false)
  assert.equal(config.dayOfSessionOrNull(start), 1)
  assert.equal(getSessionClock(start).label, 'Day 1 / 60')
  assert.equal(getSessionClock(at('2028-02-29T08:00:00Z')).day, 51)
  const last = at('2028-03-10T07:59:59Z')
  assert.equal(config.dayOfSessionOrNull(last), 60)
  assert.equal(getSessionClock(last).label, 'Day 60 / 60')
  assert.equal(config.isPostBienniumClose(last), false)
  const closed = at('2028-03-10T08:00:00Z')
  assert.equal(config.dayOfSessionOrNull(closed), null)
  assert.equal(getSessionClock(closed).inSession, false)
  assert.equal(config.isPostBienniumClose(closed), true)
  assert.equal(config.getMostRecentClosedSession(closed), '2027-2028')
  assert.equal(config.getClosedSessions(closed)[0], '2027-2028')
})

test('the annual interim preserves carryover eligibility until the biennium ends', async () => {
  const [config, { getSessionClock }] = await modules
  const summer = at('2027-07-01T19:00:00Z')
  assert.equal(config.isInterimPeriod(summer), true)
  assert.equal(config.isPostBienniumClose(summer), false)
  assert.equal(config.getMostRecentClosedSession(summer), '2025-2026')
  assert.equal(config.getClosedSessions(summer).includes('2027-2028'), false)
  assert.equal(config.dayOfSessionOrNull(summer), null)
  assert.equal(getSessionClock(summer).label, 'Interim')
  assert.equal(getSessionClock(at('2028-01-01T07:59:59Z')).daysToNextSession, 10)
  assert.equal(getSessionClock(at('2028-01-01T08:00:00Z')).daysToNextSession, 9)
})

test('cutoffs use the annual draft calendar and do not repeat 2027 dates in 2028', async () => {
  const [config] = await modules
  const cutoffs = config.getSessionCutoffs(at('2027-01-11T08:00:00Z'))
  assert.deepEqual(cutoffs.map(c => c.date), ['2027-02-19', '2027-02-26', '2027-03-10', '2027-03-31', '2027-04-06', '2027-04-14'])
  assert.ok(cutoffs.every(c => c.label.endsWith('(draft)') && c.estimated && c.source))
  assert.equal(config.getSessionCutoffs(at('2027-02-20T07:59:59Z'))[0].passed, false)
  assert.equal(config.getSessionCutoffs(at('2027-02-20T08:00:00Z'))[0].passed, true)
  assert.deepEqual(config.getSessionCutoffs(at('2027-06-01T12:00:00Z')), [])
  assert.deepEqual(config.getSessionCutoffs(at('2028-01-10T08:00:00Z')), [])
})

test('date formatting and countdowns use calendar dates across both DST changes', async () => {
  const [config] = await modules
  assert.equal(config.daysUntil('2027-03-15', at('2027-03-14T08:00:00Z')), 1)
  assert.equal(config.daysUntil('2027-11-08', at('2027-11-07T07:00:00Z')), 1)
  assert.equal(config.daysUntil('2027-11-08', at('2027-11-08T07:59:59Z')), 1)
  assert.equal(config.daysUntil('2027-11-08', at('2027-11-08T08:00:00Z')), 0)
  assert.equal(config.formatSessionDate('2027-01-11'), 'January 11, 2027')
  for (const bad of [null, '', 'not-a-date', '2027-02-30', '2027-13-01']) {
    assert.equal(config.formatSessionDate(bad), 'session dates TBD')
  }
})

test('the same instants yield identical clocks on Pacific, UTC, and Tokyo hosts', async () => {
  const program = `import {getSessionClock} from '${clockUrl}'; process.stdout.write(JSON.stringify(['2027-01-11T07:59:59Z','2027-03-15T07:00:00Z','2027-04-26T07:00:00Z','2028-01-01T07:59:59Z','2028-03-10T08:00:00Z'].map(x=>getSessionClock(new Date(x)))));`
  const outputs = ['America/Los_Angeles', 'UTC', 'Asia/Tokyo'].map(TZ =>
    execFileSync(process.execPath, ['--input-type=module', '-e', program], { env: { ...process.env, TZ }, encoding: 'utf8' }))
  assert.equal(outputs[0], outputs[1])
  assert.equal(outputs[1], outputs[2])
})
