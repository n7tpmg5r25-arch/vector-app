const fs = require('node:fs');
const { pipelineContext } = require('../app/lib/sync-session.cjs');

const context = pipelineContext(new Date(), {
  force: process.env.FORCE_SYNC === 'true',
  nightly: process.argv.includes('--nightly'),
});
const env = {
  CURRENT_BIENNIUM: context.biennium,
  CURRENT_YEAR: context.year,
  SYNC_SESSION: context.session,
  SESSION_START: context.calendar.start,
  COMMITTEE_CUTOFF: context.calendar.committee,
  FLOOR_CUTOFF: context.calendar.floor,
  OPPOSITE_CUTOFF: context.calendar.opposite,
  SINE_DIE: context.calendar.end,
};
if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, Object.entries(env).map(([key, value]) => `${key}=${value}\n`).join(''));
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `run=${context.run}\n`);
console.log(JSON.stringify({ ...env, period: context.period, cadence: context.cadence, run: context.run, estimatedCalendar: Boolean(context.calendar.estimated) }));
