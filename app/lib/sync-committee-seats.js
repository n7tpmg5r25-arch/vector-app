// Never label the undated GetActiveCommitteeMembers feed as a future biennium.
const { resolveSyncSession } = require('./sync-session.cjs');
const { fetchLegislatureXML } = require('./sync-rosters');
const { sessionRoster, memberSeats } = require('./session-roster.cjs');
const array = value => Array.isArray(value) ? value : value ? [value] : [];

async function loadCommitteeSeats(context, fetchXML = fetchLegislatureXML) {
  const baseline = sessionRoster(context.session);
  const source = await fetchXML('CommitteeService', 'GetCommittees', { biennium: context.biennium });
  if (!source || !Object.hasOwn(source, 'ArrayOfCommittee')) throw new Error('Unexpected committee directory response.');
  const committees = array(source.ArrayOfCommittee?.Committee);
  if (!committees.length) throw new Error('Empty committee directory; keeping stored data.');
  // The dated endpoint also returns the outgoing structure during transition.
  // Until the new names exist, only import the explicitly published announcements.
  const ready = !baseline || baseline.committees.every(c => committees.some(r => r.Name === c.name && r.Agency === c.chamber));
  if (!ready) {
    return { status: 'announced', rows: baseline.members.flatMap(m => memberSeats(m.member_id, context.session).map(s => ({
      session: context.session, member_id: m.member_id, legislator_name: m.name,
      chamber: m.chamber, committee_name: s.committee_name, role: s.role,
      committee_id: String(committees.find(c => c.Name === s.committee_name && c.Agency === m.chamber)?.Id || '') || null,
    }))) };
  }
  const rows = [];
  for (const c of committees) {
    if (!['House', 'Senate'].includes(c.Agency)) continue;
    const data = await fetchXML('CommitteeService', 'GetCommitteeMembers', { biennium: context.biennium, agency: c.Agency, committeeName: c.Name });
    if (!data || !Object.hasOwn(data, 'ArrayOfMember')) throw new Error(`Unexpected roster for ${c.Name}`);
    const members = array(data.ArrayOfMember?.Member);
    if (!members.length) throw new Error(`Unpublished roster for ${c.Name}; keeping stored data.`);
    for (const m of members) {
      if (!m.Id || !String(m.Name || '').trim()) throw new Error(`Invalid membership in ${c.Name}`);
      if (baseline && !baseline.members.some(r => r.member_id === String(m.Id) && r.chamber === c.Agency)) throw new Error(`Outgoing member in ${c.Name}; directory needs review.`);
      const announced = memberSeats(String(m.Id), context.session).find(s => s.committee_name === c.Name);
      rows.push({ session: context.session, member_id: String(m.Id), legislator_name: m.Name,
        chamber: c.Agency, committee_name: c.Name, committee_id: String(c.Id), role: announced?.role || 'member' });
    }
  }
  return { status: 'published', rows };
}

async function syncCommitteeSeats(db, context = resolveSyncSession(), fetchXML = fetchLegislatureXML) {
  const result = await loadCommitteeSeats(context, fetchXML);
  if (!result.rows.length) throw new Error('No validated committee seats; keeping stored data.');
  const key = row => `${row.member_id}|${row.chamber}|${row.committee_name}`;
  const rows = [...new Map(result.rows.map(r => [key(r), r])).values()].map(r => ({ ...r, synced_at: new Date().toISOString() }));
  // Validate every source first. Upsert before removing superseded rows, so a
  // transport/write failure cannot clear the existing session directory.
  const previous = [];
  for (let offset = 0; ; offset += 1000) {
    const page = await db.from('legislator_committee_seats').select('id, member_id, chamber, committee_name')
      .eq('session', context.session).order('id').range(offset, offset + 999);
    if (page.error) throw page.error;
    previous.push(...(page.data || []));
    if ((page.data || []).length < 1000) break;
  }
  const saved = await db.from('legislator_committee_seats').upsert(rows, { onConflict: 'session,member_id,committee_name' });
  if (saved.error) throw saved.error;
  const keys = new Set(rows.map(key));
  const stale = previous.filter(r => !keys.has(key(r))).map(r => r.id);
  for (let i = 0; i < stale.length; i += 200) {
    const removed = await db.from('legislator_committee_seats').delete().eq('session', context.session).in('id', stale.slice(i, i + 200));
    if (removed.error) throw removed.error;
  }
  console.log(`Imported ${rows.length} ${result.status} committee seats for ${context.session}; removed ${stale.length} superseded rows in that session only.`);
  return { ...result, rows };
}
async function main() {
  require('dotenv').config();
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Committee sync needs its database service credentials.');
  const { createClient } = require('@supabase/supabase-js');
  await syncCommitteeSeats(createClient(url, key, { auth: { persistSession: false } }));
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { loadCommitteeSeats, syncCommitteeSeats };
