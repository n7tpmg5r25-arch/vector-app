// The browser and scheduled jobs share the same rollover dates.
const calendar = require('./session-calendar.json');

function resolveSyncSession(env = process.env, now = new Date()) {
  if (!Number.isFinite(now.getTime())) throw new Error('Invalid sync date');
  const today = now.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  const current = [...calendar].reverse().find(b => today >= (b.prefilingOpens || b.start)) || calendar[0];
  const biennium = env.CURRENT_BIENNIUM || `${current.session.slice(0, 4)}-${current.session.slice(-2)}`;
  if (!/^\d{4}-\d{2}$/.test(biennium)) throw new Error('CURRENT_BIENNIUM must be YYYY-YY');
  const startYear = Number(biennium.slice(0, 4));
  const endYear = startYear + 1;
  if (startYear % 2 !== 1 || biennium.slice(-2) !== String(endYear).slice(-2)) {
    throw new Error(`Invalid Washington biennium: ${biennium}`);
  }
  const session = `${startYear}-${endYear}`;
  if (env.SYNC_SESSION && env.SYNC_SESSION !== session) throw new Error('SYNC_SESSION does not match CURRENT_BIENNIUM');
  const year = env.CURRENT_YEAR || String(Math.min(endYear, Math.max(startYear, now.getUTCFullYear())));
  if (!/^\d{4}$/.test(year) || ![startYear, endYear].includes(Number(year))) {
    throw new Error(`CURRENT_YEAR must belong to ${biennium}`);
  }
  const entry = calendar.find(b => b.session === session);
  // Unknown future calendars must be reviewed instead of silently syncing old data.
  if (!env.CURRENT_BIENNIUM && !calendar.some(b => Number(b.session.slice(0, 4)) === endYear + 1) && now >= new Date(`${endYear}-12-01`)) {
    throw new Error('Session calendar needs the next biennium before prefiling opens');
  }
  return {
    biennium, session, year, startYear, endYear,
    prefilingOpens: entry?.prefilingOpens || `${startYear - 1}-12-01`,
    calendar: entry?.years?.[year] || null,
  };
}

function pipelineContext(now = new Date(), { force = false, nightly = false } = {}) {
  const context = resolveSyncSession({}, now);
  const dates = context.calendar;
  if (!dates) throw new Error(`No pipeline calendar for ${context.year}`);
  const today = now.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' });
  const period = today < dates.start ? 'pre_filing' : today <= dates.end ? 'session' : 'interim';
  const cadence = period === 'interim' ? 'every4h' : 'hourly';
  const hour = now.getUTCHours();
  const run = nightly || force || (hour !== 8 && (cadence === 'hourly' || [1, 5, 9, 13, 17, 21].includes(hour)));
  return { ...context, period, cadence, run };
}

module.exports = { resolveSyncSession, pipelineContext };
