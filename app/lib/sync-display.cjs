const PACIFIC = 'America/Los_Angeles';
const HOUR = 3600000;
const dayNumber = date => Date.parse(new Intl.DateTimeFormat('en-CA', {
  timeZone: PACIFIC, year: 'numeric', month: '2-digit', day: '2-digit',
}).format(date) + 'T00:00:00Z') / (24 * HOUR);

function formatSyncTimestamp(ranAtIso, now = new Date()) {
  const ranAt = new Date(ranAtIso);
  if (!ranAtIso || !Number.isFinite(ranAt.getTime())) return null;
  const ageMs = now.getTime() - ranAt.getTime();
  const time = ranAt.toLocaleTimeString('en-US', { timeZone: PACIFIC, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
  const dateLabel = ranAt.toLocaleDateString('en-US', { timeZone: PACIFIC, month: 'short', day: 'numeric' });
  const dayDelta = dayNumber(now) - dayNumber(ranAt);
  const copy = ageMs > 49 * HOUR ? `Last sync · ${Math.floor(ageMs / HOUR)} hours ago`
    : dayDelta === 0 ? `Refreshed today (${dateLabel}) · ${time}`
    : dayDelta === 1 ? `Refreshed yesterday (${dateLabel}) · ${time}`
    : `Refreshed ${dateLabel} · ${time}`;
  return { copy, stale: ageMs > 25 * HOUR };
}

// Score snapshots and historical backfills cannot establish current freshness.
async function readLatestImport(db, session) {
  const { data, error } = await db.from('sync_log')
    .select('ran_at, errors').eq('session', session).like('notes', 'sync-v2%')
    .order('ran_at', { ascending: false }).limit(1);
  if (error) throw new Error('Could not verify the latest legislative import.');
  return data?.[0] || null;
}

// Legislature dates are Washington calendar dates. The importer historically
// stores source midnight as UTC; interpreting that instant in Pacific shifts it
// to the previous day. This formatter is for legislative DATE fields only.
function formatLegislativeDate(value) {
  const day = typeof value === 'string' ? value.slice(0, 10) : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return '—';
  const date = new Date(day + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) return '—';
  return date.toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
}
module.exports = { formatSyncTimestamp, readLatestImport, formatLegislativeDate };
