const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sessionRoster } = require('../app/lib/session-roster.cjs');

// Exercise the production importer without executing the sync or opening a DB.
const source = fs.readFileSync(path.join(__dirname, '../app/lib/sync-v2.js'), 'utf8');
const start = source.indexOf('async function fetchCommitteeChairs(partyMap) {');
const end = source.indexOf('\n// ── COMMITTEE ROSTER SYNC', start);
assert.ok(start >= 0 && end > start);

function importer(roster, session = '2027-2028') {
  const warnings = [];
  const context = vm.createContext({
    SESSION: session,
    require(name) {
      assert.equal(name, './session-roster.cjs');
      return { sessionRoster(requested) { assert.equal(requested, session); return roster; } };
    },
    console: { log() {}, warn(message) { warnings.push(message); } },
    // There must be no undated membership or directory-based fallback.
    fetchXML() { throw new Error('Unexpected network request'); },
  });
  vm.runInContext(source.slice(start, end), context);
  return { load: context.fetchCommitteeChairs, warnings };
}
const snapshot = () => structuredClone(sessionRoster('2027-2028'));

test('reviewed announcements identify incoming chairs by the correct session and chamber', async () => {
  const h = importer(snapshot());
  const result = await h.load(new Map());
  const { chairMap } = result;
  assert.equal(chairMap.get('senate|agriculture & natural resources').chair, 'Sharlett Mena');
  assert.equal(chairMap.get('house|agriculture & natural resources').chair, 'Adison Richards');
  assert.equal(chairMap.get('house|appropriations').chair, 'Nicole Macri');
  assert.equal(chairMap.get('house|appropriations').party, 'D');
  assert.equal(chairMap.get('house|appropriations').session, '2027-2028');
  assert.match(chairMap.get('house|appropriations').source, /^https:\/\//);
  assert.equal([...chairMap.keys()].filter(key => key.includes('|')).length, 31);
  assert.equal([...chairMap.values()].some(info => info.chair === 'Steve Conway'), false);
  assert.equal(result.rosterData.length, 0, 'partial announcements cannot replace stored committee rosters');
  assert.equal(h.warnings.length, 0);
});

test('duplicate names have scoped identities and only unique names receive legacy aliases', async () => {
  const { chairMap } = await importer(snapshot()).load(new Map());
  assert.equal(chairMap.has('agriculture & natural resources'), false);
  assert.equal(chairMap.get('house|transportation').chair, 'Jake Fey');
  assert.equal(chairMap.get('senate|transportation').chair, 'Marko Liias');
  assert.equal(chairMap.has('transportation'), false);
  assert.equal(chairMap.get('appropriations'), chairMap.get('house|appropriations'));
  // Senate Rules names an office, so House Rules must not become a global alias.
  assert.equal(chairMap.has('senate|rules'), false);
  assert.equal(chairMap.has('rules'), false);
  assert.equal(chairMap.get('house|rules').chair, 'Laurie Jinkins');
});

test('party values are normalized using the identified member without guessing from a committee', async () => {
  const roster = snapshot();
  const id = roster.committees.find(c => c.chamber === 'House' && c.name === 'Appropriations').members.find(m => m.title === 'Chair').member_id;
  const normalized = await importer(roster).load(new Map([[id, ' Democrat ']]));
  assert.equal(normalized.chairMap.get('house|appropriations').party, 'D');
  roster.members.find(m => m.member_id === id).party = '';
  const unknown = await importer(roster).load(new Map());
  assert.equal(unknown.chairMap.get('house|appropriations').party, '');
});

test('missing or mismatched session sources stay unknown without importing outgoing roles', async () => {
  for (const roster of [null, { ...snapshot(), session: '2025-2026' }]) {
    const h = importer(roster);
    const result = await h.load(new Map());
    assert.equal(result.chairMap.size, 0);
    assert.equal(result.rosterData.length, 0);
    assert.equal(h.warnings.length, 1);
  }
  const historical = importer(sessionRoster('2025-2026'), '2025-2026');
  assert.equal((await historical.load(new Map())).chairMap.size, 0);
});

test('unknown identities, wrong chambers, and unsourced announcements reject the map safely', async () => {
  for (const change of [
    chair => { chair.member_id = 'retired-member'; },
    chair => { chair.member_id = '26178'; }, // House member in a Senate seat.
    chair => { chair.source = ''; },
  ]) {
    const roster = snapshot();
    const chair = roster.committees[0].members.find(m => m.title === 'Chair');
    change(chair);
    const h = importer(roster);
    const result = await h.load(new Map());
    assert.equal(result.chairMap.size, 0);
    assert.equal(result.rosterData.length, 0);
    assert.equal(h.warnings.length, 1);
  }
});

test('conflicting chairs and duplicate committee records cannot silently overwrite each other', async () => {
  for (const change of [
    roster => { roster.committees.push(structuredClone(roster.committees[0])); },
    roster => { const c = roster.committees[0]; c.members.push(structuredClone(c.members.find(m => m.title === 'Chair'))); },
  ]) {
    const roster = snapshot();
    change(roster);
    const h = importer(roster);
    assert.equal((await h.load(new Map())).chairMap.size, 0);
    assert.equal(h.warnings.length, 1);
  }
});
