const test = require('node:test');
const assert = require('node:assert/strict');
const { isPrefiledBill } = require('../app/lib/bill-period.cjs');

test('new biennium bills are prefiled through the Pacific convening boundary, not carryover', () => {
  const bill = { bill_id: '2027-2028-1001', stage: 1, confidence_label: 'CARRY OVER' };
  assert.equal(isPrefiledBill(bill, new Date('2026-12-16T20:00:00Z')), true);
  assert.equal(isPrefiledBill(bill, new Date('2027-01-11T07:59:59Z')), true);
  assert.equal(isPrefiledBill(bill, new Date('2027-01-11T08:00:00Z')), false);
  assert.equal(isPrefiledBill(bill, new Date('2026-12-07T07:59:59Z')), false);
  assert.equal(isPrefiledBill({ ...bill, session: '2025-2026' }, new Date('2026-12-16T20:00:00Z')), false);
  assert.equal(isPrefiledBill({ ...bill, stage: 6, confidence_label: 'LAW' }, new Date('2026-12-16T20:00:00Z')), false);
  assert.equal(bill.confidence_label, 'CARRY OVER');
});
