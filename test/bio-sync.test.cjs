const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { resolveSyncSession } = require('../app/lib/sync-session.cjs');

// Execute startup and roster selection with a database stub returning no
// members, so the test cannot scrape caucus sites or call the enrichment API.
const scriptPath = path.resolve(__dirname, '../app/scripts/enrich-legislator-bios.js');
const source = fs.readFileSync(scriptPath, 'utf8');

for (const [date, expected] of [
  ['2026-11-30T16:00:00Z', '2025-2026'],
  ['2026-12-01T16:00:00Z', '2027-2028'],
  ['2028-01-11T16:00:00Z', '2027-2028'],
]) {
  test(`bio enrichment selects ${expected} on ${date}`, async () => {
    const filters = [];
    const database = {
      from(table) {
        const query = {
          select() { return query; },
          eq(column, value) { filters.push({ table, column, value }); return query; },
          then(resolve) { resolve({ data: [], error: null }); },
        };
        return query;
      },
    };
    await vm.runInNewContext(source, {
      __dirname: path.dirname(scriptPath),
      require(name) {
        if (name === '@supabase/supabase-js') return { createClient: () => database };
        if (name === 'dotenv') return { config() {} };
        if (name === 'path') return path;
        if (name === '../lib/sync-session.cjs') {
          return { resolveSyncSession: () => resolveSyncSession({}, new Date(date)) };
        }
        throw new Error(`Unexpected dependency ${name}`);
      },
      process: {
        argv: ['node', scriptPath],
        env: { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_KEY: 'test-key', FUNCTION_SECRET: 'test-secret' },
        exit(code) { throw new Error(`Unexpected exit ${code}`); },
      },
      console: { log() {}, warn() {}, error() {} },
      fetch() { throw new Error('The test must not make network requests'); },
    });
    assert.deepEqual(filters, [
      { table: 'v_member_stats_by_session', column: 'session', value: expected },
      { table: 'v_member_stats_by_session', column: 'currently_seated', value: true },
    ]);
  });
}
