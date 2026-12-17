const test = require('node:test');
const assert = require('node:assert/strict');
const { sessionRoster, mergeMemberStats, memberSeats, reconcileRoster } = require('../app/lib/session-roster.cjs');
const { syncRosters } = require('../app/lib/sync-rosters');
const { loadCommitteeSeats, syncCommitteeSeats } = require('../app/lib/sync-committee-seats');
const session = '2027-2028', context = { session, biennium: '2027-28' };
const snapshot = sessionRoster(session);
const raw = () => snapshot.members.map(m => ({ Id: m.member_id, Name: m.name, Agency: m.chamber, Party: m.party, District: m.district, Phone: m.phone, Email: m.email }));

test('reviewed incoming directory has every district seat, new legislators, and chamber changes', () => {
  assert.equal(snapshot.members.length, 147);
  assert.equal(new Set(snapshot.members.map(m => m.member_id)).size, 147);
  for (let district = 1; district <= 49; district++) {
    assert.equal(snapshot.members.filter(m => +m.district === district && m.chamber === 'House').length, 2);
    assert.equal(snapshot.members.filter(m => +m.district === district && m.chamber === 'Senate').length, 1);
  }
  for (const name of ['Stacy Willoughby', 'Jenn Marie Strickling', 'Colin Hastings', 'Michael Shepard']) assert.ok(snapshot.members.some(m => m.name === name));
  for (const name of ['Cyndy Jacobsen', 'Steve Conway', 'Jesse Salomon', 'Sharon Shewmake', 'Skyler Rude']) assert.ok(!snapshot.members.some(m => m.name === name));
  assert.equal(snapshot.members.find(m => m.name === 'Nikki Torres').district, '8');
  assert.equal(snapshot.members.find(m => m.name === 'Sharlett Mena').chamber, 'Senate');
});

test('members with no bills remain visible and outgoing sponsors are excluded only from the new directory', () => {
  const rows = [{ member_id: '972', name: 'Steve Conway', bill_count: 20, session }, { name: 'Sharlett Mena', bill_count: 2, party: '?', chamber: '?', session }];
  const merged = mergeMemberStats(rows, session);
  assert.equal(merged.length, 147);
  assert.equal(merged.find(m => m.name === 'Sharlett Mena').bill_count, 2);
  assert.equal(merged.find(m => m.name === 'Sharlett Mena').party, 'D');
  assert.equal(merged.find(m => m.name === 'Stacy Willoughby').bill_count, 0);
  assert.equal(mergeMemberStats(rows, '2025-2026'), rows);
});

test('announced committees are partial, identified, and do not recycle outgoing roles', () => {
  assert.equal(snapshot.committees.filter(c => c.chamber === 'House').length, 18);
  assert.equal(snapshot.committees.filter(c => c.chamber === 'Senate').length, 14);
  for (const c of snapshot.committees) {
    assert.equal(c.complete, false);
    assert.equal(c.status, 'announced');
    assert.ok(c.members.length);
    for (const m of c.members) if (m.member_id) {
      assert.ok(snapshot.members.some(r => r.member_id === m.member_id && r.chamber === c.chamber));
      assert.match(m.source, /^https:\/\//);
    }
  }
  const sena = snapshot.committees.find(c => c.chamber === 'Senate' && c.name === 'Agriculture & Natural Resources');
  assert.equal(sena.members.find(m => m.title === 'Chair').member_name, 'Sharlett Mena');
  assert.ok(!memberSeats('26176', session).some(s => s.committee_name === sena.name && s.role === 'chair'));
});

test('official roster reconciliation rejects missing, duplicate, malformed, and overfilled districts before any write', async () => {
  const source = raw();
  source.push({ Id: '31528', Name: 'Cyndy Jacobsen', Agency: 'House', Party: 'R', District: '25' });
  source.find(m => m.Id === '34047').District = '15';
  assert.equal(reconcileRoster(source, session).length, 147);
  for (const data of [[], raw().slice(1), [...raw(), raw()[0]], raw().map((m, i) => i ? m : { ...m, District: '50' })]) {
    let written = false;
    const db = { from() { written = true; throw Error('must not write'); } };
    await assert.rejects(syncRosters(db, context, async () => ({ ArrayOfMember: { Member: data } })));
    assert.equal(written, false);
  }
});

test('roster import populates the selected biennium without modifying historical votes', async () => {
  let saved;
  const db = { from(table) { assert.equal(table, 'legislator_party_history'); return { async upsert(rows) { saved = rows; return { error: null }; } }; } };
  await syncRosters(db, context, async (service, method, params) => {
    assert.deepEqual(params, { biennium: '2027-28' }); return { ArrayOfMember: { Member: raw() } };
  });
  assert.equal(saved.length, 147);
  assert.ok(saved.every(r => r.biennium === session && r.member_id && r.full_name));
});

test('old committee API structure uses sourced announcements instead of copying the undated active roster', async () => {
  const calls = [];
  const result = await loadCommitteeSeats(context, async (service, method, params) => {
    calls.push({ method, params }); return { ArrayOfCommittee: { Committee: { Id: '1', Name: 'Housing', Agency: 'Senate' } } };
  });
  assert.deepEqual(calls, [{ method: 'GetCommittees', params: { biennium: '2027-28' } }]);
  assert.equal(result.status, 'announced');
  assert.equal(result.rows.length, 165); // Lieutenant governor is not a member_id row.
  assert.ok(result.rows.every(r => r.member_id && r.session === session));
  assert.ok(result.rows.some(r => r.committee_name === 'Housing & Local Government'));
  assert.ok(!result.rows.some(r => r.legislator_name === 'Melanie Morgan'));
});

test('source failures and failed seat writes never clear existing memberships', async () => {
  const events = [];
  const db = { from() { return {
    select() { return this; }, order() { return this; }, range() { return this; }, eq() { return this; },
    then(resolve) { resolve({ data: [{ id: 1, member_id: null }], error: null }); },
    async upsert() { events.push('upsert'); return { error: new Error('write failed') }; },
    delete() { events.push('delete'); return this; },
  }; } };
  await assert.rejects(syncCommitteeSeats(db, context, async () => { throw Error('offline'); }), /offline/);
  assert.deepEqual(events, []);
  await assert.rejects(syncCommitteeSeats(db, context, async () => ({ ArrayOfCommittee: { Committee: { Name: 'Housing', Agency: 'Senate' } } })), /write failed/);
  assert.deepEqual(events, ['upsert']);
});

test('superseded membership cleanup is restricted to exact old IDs in the selected session', async () => {
  const filters = [], deleted = [];
  const db = { from() { let deletion = false; return {
    select() { return this; }, order() { return this; }, range() { return this; }, eq(column, value) { if (deletion) filters.push([column, value]); return this; },
    then(resolve) { resolve({ data: [{ id: 800, member_id: null }, { id: 801, member_id: 'outgoing' }], error: null }); },
    async upsert(rows) { assert.ok(rows.every(r => r.session === session)); return { error: null }; },
    delete() { deletion = true; return this; },
    async in(column, values) { assert.equal(column, 'id'); deleted.push(...values); return { error: null }; },
  }; } };
  await syncCommitteeSeats(db, context, async () => ({ ArrayOfCommittee: { Committee: { Name: 'Housing', Agency: 'Senate' } } }));
  assert.deepEqual(filters, [['session', session]]);
  assert.deepEqual(deleted, [800, 801]);
});

test('committee cleanup reads beyond the database row cap and never deletes another session', async () => {
  const previous = Array.from({ length: 1205 }, (_, id) => ({ id, member_id: null }));
  const pages = [], removed = [];
  let saved = false;
  const db = { from() { let deletion = false; return {
    select() { return this; }, order(field) { assert.equal(field, 'id'); return this; },
    eq(field, value) { assert.equal(field, 'session'); assert.equal(value, session); return this; },
    async range(start, end) { pages.push(start); return { data: previous.slice(start, end + 1), error: null }; },
    async upsert() { saved = true; return { error: null }; },
    delete() { deletion = true; assert.ok(saved); return this; },
    async in(field, ids) { assert.ok(deletion); assert.equal(field, 'id'); assert.ok(ids.length <= 200); removed.push(...ids); return { error: null }; },
  }; } };
  await syncCommitteeSeats(db, context, async () => ({ ArrayOfCommittee: { Committee: { Name: 'Housing', Agency: 'Senate' } } }));
  assert.deepEqual(pages, [0, 1000]);
  assert.equal(new Set(removed).size, 1205);
});

test('historical imports retain the established handling of members who changed chambers', () => {
  const rows = reconcileRoster([
    { Id: '34024', Name: 'Emily Alvarado', Agency: 'House', Party: 'D', District: '34' },
    { Id: '34024', Name: 'Emily Alvarado', Agency: 'Senate', Party: 'D', District: '34' },
  ], '2025-2026');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].chamber, 'Senate');
});
