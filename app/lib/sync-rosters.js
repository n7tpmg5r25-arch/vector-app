// Session-scoped official member import. Historical rows and votes are retained.
const { resolveSyncSession } = require('./sync-session.cjs');
const { reconcileRoster } = require('./session-roster.cjs');

async function fetchLegislatureXML(service, method, params = {}) {
  const { parseStringPromise } = require('xml2js');
  const base = process.env.WA_API_BASE || 'https://wslwebservices.leg.wa.gov';
  const url = new URL(`${base}/${service}.asmx/${method}`);
  if (url.protocol !== 'https:') throw new Error('Legislature requests require HTTPS.');
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const response = await fetch(url, { signal: AbortSignal.timeout(20000), headers: { 'User-Agent': 'VectorWA-directory/1.0' } });
  if (!response.ok) throw new Error(`${method}: HTTP ${response.status}`);
  return parseStringPromise(await response.text(), { explicitArray: false });
}

async function syncRosters(db, context = resolveSyncSession(), fetchXML = fetchLegislatureXML) {
  const data = await fetchXML('SponsorService', 'GetSponsors', { biennium: context.biennium });
  if (!data || !Object.hasOwn(data, 'ArrayOfMember')) throw new Error('Unexpected member roster response.');
  const raw = data.ArrayOfMember?.Member;
  const roster = reconcileRoster(Array.isArray(raw) ? raw : raw ? [raw] : [], context.session);
  const rows = roster.map(m => ({ member_id: m.member_id, biennium: context.session,
    full_name: m.name, agency: m.chamber, party: m.party, district: m.district,
    phone: m.phone, email: m.email, last_seen_at: new Date().toISOString() }));
  const { error } = await db.from('legislator_party_history').upsert(rows, { onConflict: 'member_id,biennium' });
  if (error) throw new Error(`Roster import failed: ${error.message}`);
  console.log(`Imported ${rows.length} member profiles for ${context.session}; historical records retained.`);
  return rows;
}

async function main() {
  require('dotenv').config();
  const flag = name => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined; };
  const context = resolveSyncSession({ ...process.env,
    ...(flag('biennium') ? { CURRENT_BIENNIUM: flag('biennium') } : {}),
    ...(flag('session') ? { SYNC_SESSION: flag('session') } : {}),
  });
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Roster sync needs its database service credentials.');
  const { createClient } = require('@supabase/supabase-js');
  await syncRosters(createClient(url, key, { auth: { persistSession: false } }), context);
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { syncRosters, fetchLegislatureXML };
