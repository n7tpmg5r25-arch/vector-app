const { isPrefiledBill } = require('./bill-period.cjs');

const PREFILING_SUMMARY_NOTICE = 'AI summary hidden because its status narrative conflicts with this bill’s prefiling record. Read the official bill text for details.';

// This is a conservative display guard, not a summary validator or a rewrite.
// Keep the stored text intact. Only clear claims about this bill's completed
// session or current committee/carryover status contradict a prefiling record.
function contradictsPrefiling(summary, bill) {
  const number = String(bill.bill_number || String(bill.bill_id || '').split('-').at(-1) || '');
  const billLabel = /^\d+$/.test(number) ? `(?:hb|sb|hjr|sjr|hjm|sjm)\\s*${number}` : '(?!)';
  const subject = new RegExp(`^(?:${billLabel}|(?:the|this) (?:bill|measure)|it)\\b`, 'i');
  const claims = String(summary).replace(/\*\*/g, '').replace(/^\s*#+\s*/gm, '')
    .replace(/[‐‑–—]/g, '-').split(/(?<=[.!?])\s+|\n+/);

  return claims.some(raw => {
    const claim = raw.trim();
    if (!subject.test(claim)) return false;
    // A hypothetical or negated statement does not establish current status.
    if (/\b(?:if|would|could|may|might|not|never|unlike)\b/i.test(claim)
      && !/\bdid not advance (?:in|during) (?:its |the )?(?:(?:initial|previous|prior|current|\d{4}) )?(?:legislative )?session\b/i.test(claim)) return false;

    // Require a status predicate directly after this bill's subject. Policy
    // provisions can carry tax credits, balances, or leave over into a new year.
    const predicate = claim.replace(subject, '').trim().replace(/^(?:currently|still)\s+/i, '');
    return /^(?:remains?|is|was|stalled) (?:still |currently )?in (?:the )?committee\b/i.test(predicate)
      || /^(?:has been |had been |was |is |has )?carried[ -]?over\b/i.test(predicate)
      || /^(?:(?:is|was|has been) )?(?:classified|marked|designated) (?:as |for )?(?:a )?carry[ -]?over\b/i.test(predicate)
      || /^(?:has|retains|carries) (?:a )?carry[ -]?over (?:status|outcome|designation)\b/i.test(predicate)
      || /^did not advance (?:in|during) (?:its |the )?(?:(?:initial|previous|prior|current|\d{4}) )?(?:legislative )?session\b/i.test(predicate);
  });
}

/** Return the exact allowed text and a separate notice for each display surface. */
function getDisplaySummary(bill, now = new Date()) {
  if (bill?.custom_summary) return { text: bill.custom_summary, notice: '', suppressed: false, source: 'custom' };
  const text = bill?.ai_summary || '';
  if (!text) return { text: '', notice: '', suppressed: false, source: null };

  // An explicit source status remains a prefiling record until it is updated,
  // even if the viewer opens a cached bill after the session convenes.
  const explicitPrefiling = /^(?:[hs]\s+)?pre[ -]?filed\b/i.test(bill.status || '')
    && (bill.stage || 0) <= 2
    && !['LAW', 'DEAD', 'PASSED_CHAMBER'].includes(bill.confidence_label);
  const suppressed = (explicitPrefiling || isPrefiledBill(bill, now)) && contradictsPrefiling(text, bill);
  return { text: suppressed ? '' : text, notice: suppressed ? PREFILING_SUMMARY_NOTICE : '', suppressed, source: 'ai' };
}

module.exports = { getDisplaySummary };
