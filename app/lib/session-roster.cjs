// Reviewed public transition data. Historical records are never deleted.
const transition = require('./data/session-2027-2028.json');

function sessionRoster(session) {
  return session === transition.session ? transition : null;
}

function mergeMemberStats(rows, session, roster = sessionRoster(session)?.members) {
  if (!roster) return rows;
  const byId = new Map(rows.filter(r => r.member_id).map(r => [String(r.member_id), r]));
  const byName = new Map(rows.map(r => [r.name, r]));
  return roster.map(member => {
    const stats = byId.get(member.member_id) || byName.get(member.name) || {};
    const seats = memberSeats(member.member_id, session);
    return {
      bill_count: 0, committee_passes: 0, hearing_count: 0, laws_passed: 0,
      avg_score: 0, top_score: 0, pass_rate: 0, tier: 3, committees: [],
      ...stats, ...member, session,
      is_chair: seats.some(s => s.role === 'chair'),
      currently_seated: false, biennium_has_vote_data: false,
    };
  });
}

function sessionCommittees(session) {
  return sessionRoster(session)?.committees || [];
}

function memberSeats(memberId, session) {
  return sessionCommittees(session).flatMap(c => c.members
    .filter(m => m.member_id && String(m.member_id) === String(memberId))
    .map(m => ({ committee_name: c.name, chamber: c.chamber, title: m.title,
      role: m.title === 'Chair' ? 'chair' : m.title.startsWith('Vice Chair') ? 'vice_chair' : m.title.startsWith('Ranking') ? 'ranking_member' : 'member',
      source: m.source, status: c.status })));
}

// SponsorService contains historical/transition entries; validate the whole
// roster before importing it. A malformed or incomplete feed cannot erase it.
function reconcileRoster(raw, session) {
  if (!Array.isArray(raw) || !raw.length) throw new Error('The official roster is empty.');
  const baseline = sessionRoster(session);
  const corrections = new Map((baseline?.corrections || []).map(c => [c.member_id, c]));
  const rows = [];
  const seen = new Set();
  for (const member of raw) {
    const id = String(member.Id || '').trim(), name = String(member.Name || '').trim();
    if (!id || !name) continue;
    const correction = corrections.get(id);
    if (correction?.action === 'exclude') continue;
    if (seen.has(id) && baseline) throw new Error(`Duplicate roster identity: ${id}`);
    seen.add(id);
    const row = { member_id: id, name, chamber: member.Agency, party: member.Party,
      district: correction?.action === 'district' ? correction.value : String(member.District || ''),
      phone: member.Phone || null, email: member.Email || null };
    if (!['House', 'Senate'].includes(row.chamber) || !['D', 'R', 'I'].includes(row.party) || !/^[1-9]\d?$/.test(row.district) || +row.district > 49) {
      throw new Error(`Invalid official roster row: ${id}`);
    }
    // Historical SponsorService feeds repeat members who changed chambers.
    // Preserve the previous importer's last-row rule for those archives.
    const previous = rows.findIndex(r => r.member_id === id);
    if (previous >= 0) rows[previous] = row;
    else rows.push(row);
  }
  if (baseline) {
    for (let district = 1; district <= 49; district++) {
      for (const [chamber, count] of [['House', 2], ['Senate', 1]]) {
        if (rows.filter(r => +r.district === district && r.chamber === chamber).length !== count) {
          throw new Error(`Official roster needs review: ${chamber} district ${district}`);
        }
      }
    }
  }
  return rows;
}

module.exports = { sessionRoster, sessionCommittees, memberSeats, mergeMemberStats, reconcileRoster };
