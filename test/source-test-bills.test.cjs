const test = require('node:test');
const assert = require('node:assert/strict');
const { isSourceTestBill, isPlaceholderBill, withVerifiedBills, SOURCE_TEST_BILL_IDS } = require('../app/lib/source-test-bills.cjs');

test('all seven observed source placeholders are recognized by exact title', () => {
  const examples = [
    ['3050', '1'], ['3051', '2'], ['3052', '4'],
    ['7990', '7'], ['7991', '8'], ['7992', '9'], ['7993', '11'],
  ];
  for (const [number, suffix] of examples) {
    const detail = { Biennium: '2027-28', BillNumber: number, LongDescription: `Testing Bill ${suffix}` };
    assert.equal(isSourceTestBill(detail), true);
    assert.equal(isSourceTestBill({ BillNumber: number, _prefiledLegislation: detail }), true);
    assert.equal(isSourceTestBill({ bill_id: `2027-2028-${number}`, title: detail.LongDescription }), true);
    assert.equal(isSourceTestBill({ raw_data: { summary: detail } }), true);
  }
  assert.deepEqual(SOURCE_TEST_BILL_IDS, examples.map(([number]) => `2027-2028-${number}`));
  assert.equal(SOURCE_TEST_BILL_IDS.includes('2025-2026-7990'), false);
});

test('ordinary testing-related legislation and incomplete prefile details are retained', () => {
  for (const title of [
    'Providing blood-borne pathogen testing to certain educators and educational employees.',
    'Concerning testing of drinking water.',
    'Testing bill payment systems for state agencies.',
    'Testing Bill 7 protections for students',
    'Concerning the testing bill of rights.',
  ]) {
    assert.equal(isSourceTestBill({ LongDescription: title, IntroducedDate: '0001-01-01T00:00:00' }), false, title);
  }
  for (const record of [null, undefined, {}, '', { BillId: 'SB 7990' }, { LongDescription: null }, { ai_summary: 'Testing Bill 7' }]) {
    assert.equal(isSourceTestBill(record), false);
  }
});

test('normalization is narrow and substantive full titles take priority over abbreviations', () => {
  for (const title of ['Testing Bill', ' testing BILL 11 ', 'Testing  Bill 7.', 'Testing Bill 9;']) {
    assert.equal(isSourceTestBill({ ShortDescription: title }), true);
  }
  assert.equal(isSourceTestBill({ LongDescription: 'Concerning medical testing requirements.', ShortDescription: 'Testing Bill' }), false);
  assert.equal(isSourceTestBill({ title: 'Concerning medical testing requirements.', raw_data: { summary: { LongDescription: 'Testing Bill 7' } } }), false);
});

test('hydrated rows retain legitimate same-ID replacements and unknown titles', () => {
  for (const bill_id of SOURCE_TEST_BILL_IDS) {
    assert.equal(isPlaceholderBill({ bill_id }), false);
    assert.equal(isPlaceholderBill({ bill_id, title: 'Concerning health care.' }), false);
    assert.equal(isPlaceholderBill({ bill_id, title: null }), false);
    assert.equal(isPlaceholderBill({ bill_id, title: 'Testing Bill 7' }), true);
  }
  const oldSource = { summary: { LongDescription: 'Testing Bill 7' } };
  assert.equal(isPlaceholderBill({ bill_id: '2027-2028-7990', title: 'Concerning health care.', raw_data: oldSource }), false);
  assert.equal(isPlaceholderBill({ bill_id: '2027-2028-7990', title: null, raw_data: oldSource }), false);
  assert.equal(isPlaceholderBill({ bill_id: '2025-2026-7990', title: 'Concerning health care.' }), false);
  assert.equal(isPlaceholderBill({ bill_id: '2027-2028-5123', title: 'Providing blood-borne pathogen testing to certain educators and educational employees.' }), false);
  assert.equal(isPlaceholderBill({ title: 'Testing Bill 12' }), true);
  assert.equal(isPlaceholderBill(null), false);
});

// Interpret the small PostgREST OR grammar used here, including SQL null
// semantics. Assert the returned rows/count, not just a matching filter string.
function readQuery(rows) {
  let visible = rows;
  return {
    or(expression) {
      const clauses = [...expression.matchAll(/([a-z_]+)\.(not\.in|is)\.(\([^)]*\)|null)/g)];
      assert.equal(clauses.map(match => match[0]).join(','), expression, 'valid PostgREST OR clauses');
      visible = visible.filter(row => clauses.some(([, column, operator, value]) => {
        if (operator === 'is') return value === 'null' && row[column] == null;
        const values = value.slice(1, -1).split(',').map(item => item.startsWith('"') ? JSON.parse(item) : item);
        return row[column] != null && !values.includes(row[column]);
      }));
      return this;
    },
    count() { return visible.length; },
    rows() { return visible; },
  };
}

test('server filter hides all seven known placeholders but permits updated titles and other sessions', () => {
  const suffixes = [1, 2, 4, 7, 8, 9, 11];
  const placeholders = SOURCE_TEST_BILL_IDS.map((bill_id, index) => ({ bill_id, title: `Testing Bill ${suffixes[index]}` }));
  const keep = [
    ...SOURCE_TEST_BILL_IDS.map(bill_id => ({ bill_id, title: 'Concerning health care.' })),
    { bill_id: '2027-2028-7990', title: 'Providing blood-borne pathogen testing to certain educators and educational employees.' },
    { bill_id: '2027-2028-7991', title: 'Testing Bill 8 protections for students' },
    { bill_id: '2027-2028-7992', title: null },
    { bill_id: '2025-2026-7990', title: 'Testing Bill 7' },
    { bill_id: '2027-2028-5123', title: 'Providing blood-borne pathogen testing to certain educators and educational employees.' },
    { bill_id: '2027-2028-1000', title: 'Testing Bill 7' },
  ];
  const query = readQuery([...placeholders, ...keep]);
  assert.equal(withVerifiedBills(query), query);
  assert.equal(query.count(), keep.length);
  assert.deepEqual(query.rows(), keep);
});
