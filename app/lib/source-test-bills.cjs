/**
 * Explicit placeholder titles observed in the Legislature prefiling import.
 * Do not match the word "testing" generally: real legislation covers medical,
 * educational, and environmental testing. Missing dates/details are also normal
 * for prefiled bills and are not evidence that a bill is a placeholder.
 */
const PLACEHOLDER_TITLE = /^testing\s+bill(?:\s+\d+)?[.;]?$/i;

// Source snapshots for these seven 2027–28 bills contain "Testing Bill N"
// titles and a December 15, 2026 prefiling action. On December 18 they were
// absent from the current official prefile feed. Keep their stored records for
// audit; omit these exact, session-qualified IDs from public counts and lists
// only while their titles remain placeholders. An authoritative replacement
// with a substantive title must become visible, even under the same ID.
const SOURCE_TEST_BILL_IDS = Object.freeze([
  '2027-2028-3050', '2027-2028-3051', '2027-2028-3052',
  '2027-2028-7990', '2027-2028-7991', '2027-2028-7992', '2027-2028-7993',
]);
const SOURCE_TEST_BILL_TITLES = Object.freeze([1, 2, 4, 7, 8, 9, 11].map(number => `Testing Bill ${number}`));

/** Accept official detailed legislation, inventory entries, or stored bills.
 *  Prefer the full/current title over a short description or old source copy.
 *  Call before scoring, summarizing, or writing a newly fetched record. */
function isSourceTestBill(record) {
  if (!record || typeof record !== 'object') return false;
  const cached = record._prefiledLegislation;
  const summary = record.raw_data?.summary;
  const titles = [
    record.LongDescription, record.title, cached?.LongDescription, summary?.LongDescription,
    record.ShortDescription, cached?.ShortDescription, summary?.ShortDescription,
  ];
  const title = titles.find(value => typeof value === 'string' && value.trim());
  return typeof title === 'string' && PLACEHOLDER_TITLE.test(title.trim());
}

/** Hydrated bills require a placeholder title; an ID alone is insufficient.
 *  A current stored title, including null, takes priority over an old snapshot. */
function isPlaceholderBill(bill) {
  if (bill && Object.prototype.hasOwnProperty.call(bill, 'title')) {
    return typeof bill.title === 'string' && PLACEHOLDER_TITLE.test(bill.title.trim());
  }
  return isSourceTestBill(bill);
}

/** Apply after select() on a top-level bills query, including head/count reads.
 *  This only filters the response; it does not mutate any stored bill. For a
 *  nested relation (tracked_bills.bills, agenda items, etc.), filter the joined
 *  bill with isPlaceholderBill instead of applying this to its parent table. */
function withVerifiedBills(query) {
  // NOT (known ID AND known placeholder title). SQL NOT IN does not match
  // null, so explicitly retain missing titles pending authoritative details.
  const ids = SOURCE_TEST_BILL_IDS.join(',');
  const titles = SOURCE_TEST_BILL_TITLES.map(title => `"${title}"`).join(',');
  return query.or(`bill_id.not.in.(${ids}),title.not.in.(${titles}),title.is.null`);
}

module.exports = { isSourceTestBill, isPlaceholderBill, withVerifiedBills, SOURCE_TEST_BILL_IDS };
