const test = require('node:test');
const assert = require('node:assert/strict');
const { getDisplaySummary } = require('../app/lib/summary-display.cjs');
const now = new Date('2026-12-19T20:00:00Z');
const prefiled = { bill_id: '2027-2028-1001', bill_number: '1001', session: '2027-2028', stage: 1, status: 'H Prefiled' };

test('a prefiled bill hides clear committee and prior-session AI claims without rewriting storage', () => {
  for (const ai_summary of [
    'HB 1001 remains in committee. It did not advance during its initial legislative session.',
    '**EXECUTIVE SUMMARY**\nThis bill has carry-over status.',
    'The measure was carried over from the previous session.',
    'It is classified as a carryover measure.',
  ]) {
    const input = { ...prefiled, ai_summary };
    const result = getDisplaySummary(input, now);
    assert.equal(result.suppressed, true, ai_summary);
    assert.equal(result.text, '');
    assert.match(result.notice, /conflicts with this bill’s prefiling record/);
    assert.equal(input.ai_summary, ai_summary);
  }
});

test('policy text, prior legislation, hypotheticals, and negated status stay visible', () => {
  for (const ai_summary of [
    'This bill changes medical testing standards.',
    'The prior bill was carried over. This bill changes the deadline.',
    'The bill would remain in committee if not scheduled.',
    'This bill is not in committee.',
    'The bill allows a tax credit to be carried over for five years.',
    'This measure implements recommendations from a committee.',
  ]) {
    assert.equal(getDisplaySummary({ ...prefiled, ai_summary }, now).text, ai_summary);
  }
});

test('analyst text is preserved verbatim even when it discusses a prior session', () => {
  const custom_summary = '  The bill was carried over. Analyst correction follows.  ';
  const result = getDisplaySummary({ ...prefiled, custom_summary, ai_summary: 'HB 1001 remains in committee.' }, now);
  assert.deepEqual(result, { text: custom_summary, notice: '', suppressed: false, source: 'custom' });
});

test('explicit stale prefiling records stay guarded after convening; historical records do not', () => {
  const ai_summary = 'HB 1001 remains in committee.';
  assert.equal(getDisplaySummary({ ...prefiled, ai_summary }, new Date('2027-02-01T20:00:00Z')).suppressed, true);
  const historical = { ...prefiled, session: '2025-2026', bill_id: '2025-2026-1001', status: 'H Committee', ai_summary };
  assert.equal(getDisplaySummary(historical, now).text, ai_summary);
  assert.equal(getDisplaySummary({ ...prefiled, stage: 6, confidence_label: 'LAW', ai_summary }, now).text, ai_summary);
});

test('missing summaries have no warning and session-qualified IDs supply the prefiling context', () => {
  assert.deepEqual(getDisplaySummary(null, now), { text: '', notice: '', suppressed: false, source: null });
  const bill = { bill_id: '2027-2028-1001', stage: 1, ai_summary: 'The bill remains in committee.' };
  assert.equal(getDisplaySummary(bill, now).suppressed, true);
});
