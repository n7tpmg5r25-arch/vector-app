const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

// Load the real sync code with external transport packages stubbed. These
// regressions need neither installed npm packages nor network/DB credentials.
function loadMeetings({ fetchImpl = async () => { throw new Error('Upstream unavailable'); } } = {}) {
  const filename = path.join(__dirname, '../app/lib/sync-meetings.js');
  const localRequire = createRequire(filename);
  const module = { exports: {} };
  const env = { CURRENT_BIENNIUM: '2027-28', CURRENT_YEAR: '2027' };
  const requireStub = (name) => {
    if (name === 'dotenv') return { config() {} };
    if (name === '@supabase/supabase-js') return { createClient() { throw new Error('Use the test DB'); } };
    if (name === 'node-fetch') return fetchImpl;
    if (name === 'xml2js') return { Parser: class { parseStringPromise(text) { return Promise.resolve(JSON.parse(text)); } } };
    if (name === './sync-session.cjs') {
      const helper = localRequire(name);
      return { resolveSyncSession: () => helper.resolveSyncSession(env) };
    }
    return localRequire(name);
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module,
    require: requireStub,
    process: { env },
    console: { log() {}, warn() {}, error() {} },
    URL, Date,
  }, { filename });
  return module.exports;
}

function meeting() {
  return {
    wsl_meeting_id: '123', agenda_id: 123, committee_name: 'Test Committee',
    chamber: 'House', is_joint: false, meeting_date: '2027-01-12',
    meeting_time: '10:00:00', meeting_datetime: '2027-01-12T10:00:00',
    session: '2027-2028',
  };
}

function fakeDb({ bills = [], billError = null, deleteError = null, insertError = null, nextDate = '2027-01-12' } = {}) {
  const calls = [];
  const agenda = [{ meeting_id: 7, bill_id: 'previous-bill' }];
  return {
    calls, agenda,
    from(table) {
      const query = { table, operation: 'select', filters: [] };
      const builder = {
        select() { return this; },
        eq(column, value) { query.filters.push([column, value]); return this; },
        gte() { return this; },
        order() { return this; },
        limit() { return this; },
        range(first, last) { query.range = [first, last]; return this; },
        single() { return this; },
        maybeSingle() { return this; },
        upsert(rows) { query.operation = 'upsert'; query.rows = rows; return this; },
        delete() { query.operation = 'delete'; return this; },
        insert(rows) { query.operation = 'insert'; query.rows = rows; return this; },
        update(rows) { query.operation = 'update'; query.rows = rows; return this; },
        then(resolve, reject) {
          calls.push(query);
          let result = { data: null, error: null };
          if (table === 'committees') {
            result.data = [{ id: 1, name: 'Test Committee', chamber: 'House' }];
          } else if (table === 'bills' && query.operation === 'select') {
            result = { data: bills.slice(query.range[0], query.range[1] + 1), error: billError };
          } else if (table === 'committee_meetings') {
            result.data = { id: 7 };
          } else if (table === 'meeting_agenda_items') {
            if (query.operation === 'delete') {
              result.error = deleteError;
              if (!deleteError) agenda.length = 0;
            } else if (query.operation === 'insert') {
              result.error = insertError;
              if (!insertError) agenda.push(...query.rows);
            } else {
              result.data = nextDate ? { committee_meetings: { meeting_date: nextDate } } : null;
            }
          }
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return builder;
    },
  };
}

test('meetings use the biennium even when CURRENT_YEAR is the first session year', () => {
  const { parseMeeting } = loadMeetings();
  const parsed = parseMeeting({
    AgendaId: 123, Agency: 'House', Date: '2027-01-12T10:00:00',
    Committees: { Committee: { Name: 'Test Committee', Agency: 'House' } },
  });
  assert.equal(parsed.session, '2027-2028');
});

test('an agenda bill beyond the first 1,000 session rows is linked', async () => {
  const { upsertMeetings } = loadMeetings();
  const bills = Array.from({ length: 1001 }, (_, index) => ({
    bill_id: `bill-${index}`, bill_number: String(1000 + index), chamber: 'House',
  }));
  const db = fakeDb({ bills });
  const result = await upsertMeetings(db, [meeting()], async () => [{ BillId: 'HB 2000' }]);
  assert.equal(db.agenda[0].bill_id, 'bill-1000');
  assert.equal(result.linkedBills, 1);
  assert.deepEqual(db.calls.filter(q => q.table === 'bills' && q.operation === 'select').map(q => q.range), [
    [0, 999], [1000, 1999],
  ]);
  assert.ok(db.calls.some(q => q.table === 'bills' && q.operation === 'update'));
});

test('a real agenda transport failure preserves the prior agenda and meeting timestamp', async () => {
  const { upsertMeetings } = loadMeetings();
  const db = fakeDb();
  await assert.rejects(upsertMeetings(db, [meeting()]), /Upstream unavailable/);
  assert.equal(db.agenda[0].bill_id, 'previous-bill');
  assert.equal(db.calls.filter(q => q.operation !== 'select').length, 0);
});

test('a successful empty upstream agenda still clears removed agenda items', async () => {
  const { upsertMeetings } = loadMeetings({ fetchImpl: async () => ({
    ok: true, text: async () => JSON.stringify({ ArrayOfCommitteeMeetingItem: '' }),
  }) });
  const db = fakeDb();
  const result = await upsertMeetings(db, [meeting()]);
  assert.equal(db.agenda.length, 0);
  assert.equal(result.insertedMeetings, 1);
  assert.equal(result.insertedAgenda, 0);
});

test('an unexpected agenda response preserves the stored agenda', async () => {
  const { upsertMeetings } = loadMeetings({ fetchImpl: async () => ({
    ok: true, text: async () => JSON.stringify({ Error: 'Service unavailable' }),
  }) });
  const db = fakeDb();
  await assert.rejects(upsertMeetings(db, [meeting()]), /missing ArrayOfCommitteeMeetingItem/);
  assert.equal(db.agenda[0].bill_id, 'previous-bill');
  assert.equal(db.calls.filter(q => q.operation !== 'select').length, 0);
});

test('an unexpected meetings response rejects instead of reporting no meetings', async () => {
  const { syncCommitteeMeetings } = loadMeetings({ fetchImpl: async () => ({
    ok: true, text: async () => JSON.stringify({ Error: 'Service unavailable' }),
  }) });
  const db = fakeDb();
  await assert.rejects(syncCommitteeMeetings(db), /missing ArrayOfCommitteeMeeting/);
  assert.equal(db.calls.length, 0);
});

test('valid empty meeting collections remain a successful check', async () => {
  const { syncCommitteeMeetings } = loadMeetings({ fetchImpl: async () => ({
    ok: true, text: async () => JSON.stringify({ ArrayOfCommitteeMeeting: '' }),
  }) });
  const db = fakeDb();
  const result = await syncCommitteeMeetings(db);
  assert.equal(result.insertedMeetings, 0);
  assert.equal(db.calls.length, 0);
});

test('a bill lookup failure rejects before any meeting or agenda is changed', async () => {
  const { upsertMeetings } = loadMeetings();
  const db = fakeDb({ billError: { message: 'Database unavailable' } });
  await assert.rejects(upsertMeetings(db, [meeting()], async () => []), /Meeting bill lookup failed/);
  assert.equal(db.agenda[0].bill_id, 'previous-bill');
  assert.equal(db.calls.filter(q => q.operation !== 'select').length, 0);
});

test('agenda replacement failure rejects rather than inserting duplicates', async () => {
  const { upsertMeetings } = loadMeetings();
  const db = fakeDb({ deleteError: { message: 'Write denied' } });
  await assert.rejects(upsertMeetings(db, [meeting()], async () => [{ BillId: 'HB 1000' }]), /Agenda replacement failed/);
  assert.equal(db.agenda[0].bill_id, 'previous-bill');
  assert.equal(db.calls.filter(q => q.operation === 'insert').length, 0);
});

test('an agenda insert failure is reported to the caller', async () => {
  const { upsertMeetings } = loadMeetings();
  const db = fakeDb({ insertError: { message: 'Write denied' } });
  await assert.rejects(upsertMeetings(db, [meeting()], async () => [{ BillId: 'HB 1000' }]), /Agenda insert failed/);
});

test('an agency failure rejects the sync instead of reporting an empty successful run', async () => {
  const { syncCommitteeMeetings } = loadMeetings();
  const db = fakeDb();
  await assert.rejects(syncCommitteeMeetings(db, {
    fetchMeetings: async (agency) => {
      if (agency === 'Senate') throw new Error('Timeout');
      return [];
    },
  }), /Senate meetings fetch failed: Timeout/);
  assert.equal(db.calls.length, 0);
});

test('missing upcoming date does not fabricate a hearing today', async () => {
  const { upsertMeetings } = loadMeetings();
  const db = fakeDb({ bills: [{ bill_id: 'one', bill_number: '1000', chamber: 'House' }], nextDate: null });
  await upsertMeetings(db, [meeting()], async () => [{ BillId: 'HB 1000' }]);
  assert.equal(db.calls.filter(q => q.table === 'bills' && q.operation === 'update').length, 0);
});
