const calendar = require('./session-calendar.json');

// Display context only. Never change the frozen score or historical outcomes.
function isPrefiledBill(bill, now = new Date()) {
  const session = bill?.session || String(bill?.bill_id || '').slice(0, 9);
  const window = calendar.find(row => row.session === session);
  if (!window || !window.prefilingOpens || (bill.stage || 0) > 2) return false;
  if (['LAW', 'DEAD', 'PASSED_CHAMBER'].includes(bill.confidence_label)) return false;
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  return today >= window.prefilingOpens && today < window.start;
}

module.exports = { isPrefiledBill };
