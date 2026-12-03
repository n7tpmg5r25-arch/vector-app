const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveSyncSession, pipelineContext } = require('../app/lib/sync-session.cjs');

test('frontend and pipeline switch together when prefiling opens', () => {
  const before = resolveSyncSession({}, new Date('2026-11-30T23:59:59Z'));
  const after = resolveSyncSession({}, new Date('2026-12-01T00:00:00Z'));
  assert.equal(before.session, '2025-2026');
  assert.equal(after.session, '2027-2028');
  assert.equal(after.biennium, '2027-28');
  assert.equal(after.year, '2027');
  assert.equal(after.prefilingOpens, '2026-12-01');
});

test('both years resolve to the same database session', () => {
  for (const year of ['2027', '2028']) {
    const result = resolveSyncSession({ CURRENT_BIENNIUM: '2027-28', CURRENT_YEAR: year });
    assert.equal(result.session, '2027-2028');
    assert.equal(result.year, year);
  }
});

test('invalid or mismatched configuration fails before writing', () => {
  for (const env of [
    { CURRENT_BIENNIUM: '2027-2028' },
    { CURRENT_BIENNIUM: '2026-27' },
    { CURRENT_BIENNIUM: '2027-29' },
    { CURRENT_BIENNIUM: '2027-28', CURRENT_YEAR: '2026' },
    { CURRENT_BIENNIUM: '2027-28', SYNC_SESSION: '2026-2027' },
  ]) assert.throws(() => resolveSyncSession(env));
});

test('nightly and frequent jobs target the same session through the annual cycle', () => {
  for (const date of ['2026-12-01', '2027-01-11', '2027-06-01', '2027-12-01', '2028-01-10', '2028-07-01']) {
    const now = new Date(`${date}T08:00:00Z`);
    const nightly = pipelineContext(now, { nightly: true });
    const frequent = pipelineContext(now);
    assert.equal(nightly.session, '2027-2028');
    assert.equal(nightly.session, frequent.session);
    assert.equal(nightly.run, true);
    assert.equal(frequent.run, false);
  }
});

test('interim cadence preserves the current biennium and force bypasses the gate', () => {
  const now = new Date('2027-06-01T12:00:00Z');
  const context = pipelineContext(now);
  assert.equal(context.session, '2027-2028');
  assert.equal(context.period, 'interim');
  assert.equal(context.run, false);
  assert.equal(pipelineContext(now, { force: true }).run, true);
  assert.equal(pipelineContext(new Date('2027-06-01T13:00:00Z')).run, true);
  assert.equal(pipelineContext(new Date('2026-12-01T12:00:00Z')).run, true);
});

test('a missing future calendar fails instead of silently syncing an old biennium', () => {
  assert.throws(() => resolveSyncSession({}, new Date('2028-12-01T00:00:00Z')), /calendar needs/);
});
