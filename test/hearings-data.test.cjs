const test = require('node:test');
const assert = require('node:assert/strict');

const helper = import('../app/lib/hearings-data.mjs');
const session = '2027-2028';
const now = new Date('2027-01-12T02:30:00Z'); // Still January 11 in Washington.

function bill(overrides = {}) {
  return { bill_id: '2027-2028-HB-1001', bill_number: '1001', title: 'A bill', chamber: 'House', session, final_score: 65, ...overrides };
}

function meeting(overrides = {}) {
  const linkedBill = bill();
  return {
    id: 7, session, committee_name: 'Education', meeting_date: '2027-01-12',
    meeting_time: '10:00:00', location: 'Hearing Room A',
    meeting_agenda_items: [{ id: 11, bill_id: linkedBill.bill_id, bills: linkedBill }],
    ...overrides,
  };
}

function fakeDb({ meetings = [], bills = [], meetingError = null, billError = null, transportError = null } = {}) {
  const queries = [];
  return {
    queries,
    from(table) {
      const query = { table, steps: [] };
      queries.push(query);
      const builder = {};
      for (const method of ['select', 'eq', 'gte', 'or', 'not', 'order', 'limit']) {
        builder[method] = (...args) => { query.steps.push([method, ...args]); return builder; };
      }
      builder.then = (resolve, reject) => {
        if (transportError) return Promise.reject(transportError).then(resolve, reject);
        const result = table === 'committee_meetings'
          ? { data: meetings, error: meetingError }
          : { data: bills, error: billError };
        return Promise.resolve(result).then(resolve, reject);
      };
      return builder;
    },
  };
}

test('a linked meeting bill becomes a scheduled hearing with the actual meeting day and bill link', async () => {
  const { loadHearingsData } = await helper;
  const historicalBill = bill({ hearing_date: '2027-01-05' });
  const data = await loadHearingsData(fakeDb({ meetings: [meeting()], bills: [historicalBill] }), session, now);
  assert.deepEqual(data.hearings, [{
    id: '7:2027-2028-HB-1001', bill_id: '2027-2028-HB-1001', bills: bill(),
    committee_name: 'Education', hearing_date: '2027-01-12', hearing_time: '10:00:00',
    location: 'Hearing Room A', session,
  }]);
  assert.equal(data.hearings[0].tvw_link, undefined);
  assert.equal(data.hearings[0].testimony_deadline, undefined);
  assert.deepEqual(data.billHearings, [historicalBill]);
});

test('unlinked work sessions and missing bill records do not create fake bill hearings', async () => {
  const { loadHearingsData } = await helper;
  const data = await loadHearingsData(fakeDb({ meetings: [meeting({ meeting_agenda_items: [
    { id: 11, item_type: 'Work Session', bill_id: null, bills: null },
    { id: 12, bill_id: bill().bill_id, bills: null },
  ] })] }), session, now);
  assert.deepEqual(data.hearings, []);
});

test('repeated bill agenda items appear once per meeting, retaining separate meeting dates', async () => {
  const { loadHearingsData } = await helper;
  const first = meeting();
  first.meeting_agenda_items.push({ ...first.meeting_agenda_items[0], id: 12 });
  const data = await loadHearingsData(fakeDb({ meetings: [first, meeting({ id: 8, meeting_date: '2027-01-13' })] }), session, now);
  assert.deepEqual(data.hearings.map(h => [h.id, h.hearing_date]), [
    ['7:2027-2028-HB-1001', '2027-01-12'], ['8:2027-2028-HB-1001', '2027-01-13'],
  ]);
});

test('both sources use the selected session and only scheduled meetings receive the Washington today cutoff', async () => {
  const { loadHearingsData } = await helper;
  const db = fakeDb();
  await loadHearingsData(db, '2025-2026', now);
  assert.deepEqual(db.queries.map(q => q.table), ['committee_meetings', 'bills']);
  for (const query of db.queries) assert.ok(query.steps.some(step => step[0] === 'eq' && step[1] === 'session' && step[2] === '2025-2026'));
  const steps = db.queries[0].steps;
  const cutoffIndex = steps.findIndex(step => step[0] === 'gte');
  assert.deepEqual(steps[cutoffIndex], ['gte', 'meeting_date', '2027-01-11']);
  assert.ok(cutoffIndex < steps.findIndex(step => step[0] === 'order'));
  assert.ok(cutoffIndex < steps.findIndex(step => step[0] === 'limit'));
  assert.equal(db.queries[1].steps.some(step => step[0] === 'gte'), false);
});

test('stale sessions, past meetings, missing dates, and mismatched bill relationships are excluded', async () => {
  const { loadHearingsData } = await helper;
  const data = await loadHearingsData(fakeDb({ meetings: [
    meeting({ session: '2025-2026' }),
    meeting({ meeting_date: '2027-01-10' }),
    meeting({ meeting_date: null }),
    meeting({ meeting_agenda_items: [{ bill_id: bill().bill_id, bills: bill({ session: '2025-2026' }) }] }),
    meeting({ meeting_agenda_items: [{ bill_id: 'another-bill', bills: bill() }] }),
  ] }), session, now);
  assert.deepEqual(data.hearings, []);
});

test('database and transport failures reject instead of becoming an empty calendar', async () => {
  const { loadHearingsData } = await helper;
  await assert.rejects(loadHearingsData(fakeDb({ meetingError: { message: 'Meeting query failed' } }), session, now), /Meeting query failed/);
  await assert.rejects(loadHearingsData(fakeDb({ billError: { message: 'Bill query failed' } }), session, now), /Bill query failed/);
  await assert.rejects(loadHearingsData(fakeDb({ transportError: new Error('Network unavailable') }), session, now), /Network unavailable/);
});

test('scheduled hearings respect chamber and watched-bill selections', async () => {
  const { selectScheduledHearings } = await helper;
  const hearings = [
    { bill_id: 'house-watched', bills: { chamber: 'House' } },
    { bill_id: 'house-other', bills: { chamber: 'House' } },
    { bill_id: 'senate-watched', bills: { chamber: 'Senate' } },
  ];
  const watchedIds = new Set(['house-watched', 'senate-watched']);
  assert.equal(selectScheduledHearings(hearings).length, 3);
  assert.deepEqual(selectScheduledHearings(hearings, { chamber: 'House', watchedOnly: true, watchedIds }), [hearings[0]]);
  assert.deepEqual(selectScheduledHearings(hearings, { watchedOnly: true, watchedIds }), [hearings[0], hearings[2]]);
  assert.deepEqual(selectScheduledHearings(hearings, { watchedOnly: true }), []);
});

test('date-only hearing values retain the Washington calendar day in Pacific time', async () => {
  const { formatHearingDate } = await helper;
  const previousTZ = process.env.TZ;
  process.env.TZ = 'America/Los_Angeles';
  try {
    assert.equal(formatHearingDate('2027-01-12'), 'Jan 12, 2027');
    assert.equal(formatHearingDate('2027-01-12T10:00:00'), 'Jan 12, 2027');
    assert.equal(formatHearingDate(null), '—');
    assert.equal(formatHearingDate('not-a-date'), 'not-a-date');
  } finally {
    if (previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = previousTZ;
  }
});
