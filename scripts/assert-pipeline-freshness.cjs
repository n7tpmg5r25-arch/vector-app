#!/usr/bin/env node
// A recent historical-session run must not mask an inactive current session.
// Native fetch keeps this watchdog independent of npm installation and WA APIs.
const { resolveSyncSession } = require('../app/lib/sync-session.cjs');

async function checkPipelineFreshness({ env = process.env, now = new Date(), fetchImpl = fetch } = {}) {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_KEY) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY must be set');
  }
  const context = resolveSyncSession(env, now);
  const { session } = context;
  const maxAgeHours = Number(env.MAX_AGE_HOURS || 26);
  if (!Number.isFinite(maxAgeHours) || maxAgeHours <= 0) throw new Error('MAX_AGE_HOURS must be positive');
  const headers = { apikey: env.SUPABASE_SERVICE_KEY, Authorization: `Bearer ${env.SUPABASE_SERVICE_KEY}` };
  const read = async (table, params, options = {}) => {
    const url = new URL(`/rest/v1/${table}`, env.SUPABASE_URL);
    url.search = new URLSearchParams(params).toString();
    const response = await fetchImpl(url, { ...options, headers: { ...headers, ...options.headers }, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`${table} query failed (HTTP ${response.status})`);
    return response;
  };
  const response = await read('sync_log', {
    select: 'session,ran_at,bills_fetched,errors,notes', session: `eq.${session}`,
    notes: 'like.sync-v2%', order: 'ran_at.desc', limit: '1',
  });
  const rows = await response.json();
  // Daily database snapshots can be recent while the WA importer is offline.
  if (!Array.isArray(rows) || rows.length === 0 || rows[0].session !== session || !rows[0].notes?.startsWith('sync-v2')) {
    throw new Error(`No sync_log entry from the importer found for current session ${session}`);
  }
  const latest = rows[0];
  const ageHours = (now.getTime() - Date.parse(latest.ran_at)) / 36e5;
  if (!Number.isFinite(ageHours) || ageHours < -5 / 60) throw new Error(`Invalid sync timestamp for ${session}`);
  if (ageHours > maxAgeHours) {
    throw new Error(`Session ${session} is stale: newest sync is ${ageHours.toFixed(1)}h old (limit ${maxAgeHours}h)`);
  }
  if (!(latest.errors === null || (Array.isArray(latest.errors) && latest.errors.length === 0))) {
    throw new Error(`Latest sync for ${session} reported errors; inspect its workflow run`);
  }
  if (!Number.isInteger(latest.bills_fetched) || latest.bills_fetched < 0) {
    throw new Error(`Latest sync for ${session} did not report a valid bills_fetched count`);
  }
  if (latest.bills_fetched === 0) {
    const prefiling = Number(context.year) === context.startYear && context.calendar
      && now >= new Date(context.prefilingOpens) && now < new Date(context.calendar.start);
    if (!prefiling) throw new Error(`Latest sync for ${session} fetched no bills outside prefiling`);
    const countResponse = await read('bills', { select: 'bill_id', session: `eq.${session}` }, {
      method: 'HEAD', headers: { Prefer: 'count=exact' },
    });
    const total = countResponse.headers.get('content-range')?.match(/\/(\d+)$/)?.[1];
    if (total === undefined) throw new Error(`Could not verify stored bill count for ${session}`);
    if (Number(total) !== 0) throw new Error(`Latest sync for ${session} fetched no bills despite ${total} stored bills`);
  }
  return { session, ageHours, billsFetched: latest.bills_fetched };
}

if (require.main === module) {
  checkPipelineFreshness().then(({ session, ageHours, billsFetched }) => {
    console.log(`Watchdog OK: ${session} synced ${ageHours.toFixed(1)}h ago; ${billsFetched} bills fetched.`);
  }).catch(error => { console.error(`::error::Watchdog: ${error.message}`); process.exitCode = 1; });
}

module.exports = { checkPipelineFreshness };
