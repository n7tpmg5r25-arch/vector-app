const test = require('node:test');
const assert = require('node:assert/strict');
const { checkPipelineFreshness } = require('../scripts/assert-pipeline-freshness.cjs');
const { checkSyncQuality } = require('../app/lib/assert-sync-quality.js');

const now = new Date('2026-12-02T16:00:00Z');
const env = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_SERVICE_KEY: 'test-key' };
const logger = { log() {}, error() {} };
const cleanRow = (overrides = {}) => ({
  session: '2027-2028', ran_at: '2026-12-02T08:00:00Z', bills_fetched: 1,
  bills_updated: 1, errors: null, notes: 'sync-v2.9 scoring recalibration', ...overrides,
});

function mockFetch(rows, { count = 0, status = 200, range = `*/${count}` } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (status !== 200) return new Response('{}', { status });
    if (url.pathname.endsWith('/bills')) {
      return new Response(null, { headers: range === null ? {} : { 'content-range': range } });
    }
    const session = url.searchParams.get('session')?.replace(/^eq\./, '');
    const notesPrefix = url.searchParams.get('notes')?.replace(/^like\./, '').replace(/%$/, '');
    const matching = rows.filter(row => row.session === session)
      .filter(row => !notesPrefix || row.notes?.startsWith(notesPrefix))
      .sort((a, b) => Date.parse(b.ran_at) - Date.parse(a.ran_at));
    return new Response(JSON.stringify(matching.slice(0, 1)), { headers: { 'content-type': 'application/json' } });
  };
  return { fetchImpl, calls };
}

function mockSupabase(overrides = {}) {
  const results = {
    total: { count: 1, error: null },
    titles: { count: 0, error: null },
    sponsors: { count: 0, error: null },
    party: { count: 1, error: null },
    fiscal: { data: [{ fiscal_note_size: 'none' }, { fiscal_note_size: 'small' }], error: null },
    bipartisan: { count: 1, error: null },
    log: { data: [cleanRow()], error: null },
    ...overrides,
  };
  const calls = [];
  return {
    calls,
    from(table) {
      const request = { table, filters: [], fields: null };
      const query = {
        select(fields) { request.fields = fields; return query; },
        eq(field, value) { request.filters.push([field, value]); return query; },
        like(field, value) { request.like = [field, value]; return query; },
        or(value) { request.or = value; return query; },
        in(field, value) { request.in = [field, value]; return query; },
        order(field, options) { request.order = [field, options]; return query; },
        limit(value) { request.limit = value; return query; },
        range(start, end) { request.range = [start, end]; return query; },
        then(resolve, reject) {
          calls.push(request);
          let key = 'total';
          if (table === 'sync_log') key = 'log';
          else if (request.or?.startsWith('title.')) key = 'titles';
          else if (request.or?.startsWith('prime_sponsor.')) key = 'sponsors';
          else if (request.in) key = 'party';
          else if (request.fields === 'fiscal_note_size') key = 'fiscal';
          else if (request.filters.some(([field]) => field === 'bipartisan')) key = 'bipartisan';
          let result = typeof results[key] === 'function' ? results[key](request) : results[key];
          if (key === 'log' && !result.error && Array.isArray(result.data)) {
            let rows = result.data.filter(row => request.filters.every(([field, value]) => row[field] === value));
            if (request.like) {
              const [field, value] = request.like;
              rows = rows.filter(row => row[field]?.startsWith(value.replace(/%$/, '')));
            }
            if (request.order) rows.sort((a, b) => Date.parse(b.ran_at) - Date.parse(a.ran_at));
            if (request.limit) rows = rows.slice(0, request.limit);
            result = { ...result, data: rows };
          }
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return query;
    },
  };
}

const quality = (supabase, options = {}) => checkSyncQuality({ supabase, env: {}, now, logger, ...options });
const freshness = (mock, options = {}) => checkPipelineFreshness({ env, now, fetchImpl: mock.fetchImpl, ...options });

test('watchdog filters the current session, so a recent historical sync cannot hide missing or stale data', async () => {
  const oldSession = cleanRow({ session: '2025-2026', ran_at: now.toISOString() });
  await assert.rejects(freshness(mockFetch([oldSession])), /No sync_log entry.*2027-2028/);
  await assert.rejects(freshness(mockFetch([oldSession, cleanRow({ ran_at: '2026-11-30T08:00:00Z' })])), /2027-2028 is stale/);
  const mock = mockFetch([oldSession, cleanRow()]);
  const result = await freshness(mock);
  assert.equal(result.session, '2027-2028');
  assert.equal(result.ageHours, 8);
  assert.equal(mock.calls[0].url.searchParams.get('session'), 'eq.2027-2028');
});

test('watchdog rejects failed, malformed, and missing sync results', async () => {
  for (const errors of [[{ err: 'WA API unavailable' }], 'failed', undefined]) {
    await assert.rejects(freshness(mockFetch([cleanRow({ errors })])), /reported errors/);
  }
  for (const bills_fetched of [null, -1, '1']) {
    await assert.rejects(freshness(mockFetch([cleanRow({ bills_fetched })])), /valid bills_fetched/);
  }
  for (const ran_at of ['invalid', '2026-12-02T17:00:00Z']) {
    await assert.rejects(freshness(mockFetch([cleanRow({ ran_at })])), /Invalid sync timestamp/);
  }
  await assert.rejects(freshness(mockFetch([cleanRow()], { status: 401 })), /query failed.*401/);
  await assert.rejects(freshness({ fetchImpl: async () => new Response('{}') }), /No sync_log entry/);
});

test('watchdog accepts empty prefiling only after a clean recent sync and an exact zero stored count', async () => {
  const mock = mockFetch([cleanRow({ bills_fetched: 0, errors: [] })]);
  assert.equal((await freshness(mock)).billsFetched, 0);
  assert.equal(mock.calls[1].url.searchParams.get('session'), 'eq.2027-2028');
  assert.equal(mock.calls[1].options.method, 'HEAD');
  assert.equal(mock.calls[1].options.headers.Prefer, 'count=exact');
  await assert.rejects(freshness(mockFetch([cleanRow({ bills_fetched: 0 })], { count: 5 })), /despite 5 stored bills/);
  await assert.rejects(freshness(mockFetch([cleanRow({ bills_fetched: 0 })], { range: null })), /Could not verify/);
  await assert.rejects(freshness(mockFetch([cleanRow({ bills_fetched: 0, errors: ['failed'] })])), /reported errors/);
  const activeDate = new Date('2027-01-11T16:00:00Z');
  await assert.rejects(freshness(mockFetch([cleanRow({ bills_fetched: 0, ran_at: activeDate.toISOString() })]), { now: activeDate }), /outside prefiling/);
});

test('watchdog rejects invalid age limits and missing credentials', async () => {
  await assert.rejects(freshness(mockFetch([cleanRow()]), { env: { ...env, MAX_AGE_HOURS: 'bad' } }), /MAX_AGE_HOURS/);
  await assert.rejects(freshness(mockFetch([cleanRow()]), { env: {} }), /SUPABASE_URL/);
});

test('recent snapshots and rescores cannot hide missing, stale, or failed legislative imports', async () => {
  const activeNow = new Date('2027-01-15T16:00:00Z');
  const backgroundRows = ['daily-snapshot safety net — 3411 snapshots from DB scores', 'rescore-all'].map(notes =>
    cleanRow({ notes, ran_at: activeNow.toISOString(), bills_fetched: 3411 }));
  const cases = [
    { rows: [], error: /No sync_log entry/ },
    { rows: [cleanRow({ ran_at: '2027-01-13T08:00:00Z' })], error: /is stale/ },
    { rows: [cleanRow({ ran_at: '2027-01-15T08:00:00Z', notes: 'sync-v2 — Aborted — WA API error', errors: ['upstream failed'] })], error: /reported errors/ },
  ];
  for (const { rows, error } of cases) {
    const data = [...backgroundRows, ...rows];
    await assert.rejects(freshness(mockFetch(data), { now: activeNow }), error);
    const report = await quality(mockSupabase({ log: { data } }), { now: activeNow });
    assert.ok(report.failures.some(failure => failure.name === 'sync_log'));
  }
  const data = [...backgroundRows, cleanRow({ ran_at: '2027-01-15T08:00:00Z' })];
  assert.equal((await freshness(mockFetch(data), { now: activeNow })).ageHours, 8);
  assert.deepEqual((await quality(mockSupabase({ log: { data } }), { now: activeNow })).failures, []);
});

test('prefiling importer entries pass both health checks with the new source prefix', async () => {
  const row = cleanRow({ notes: 'sync-v2 — Prefiling checked — no bills published for this biennium yet', bills_fetched: 0 });
  assert.equal((await freshness(mockFetch([row]))).billsFetched, 0);
  assert.deepEqual((await quality(mockSupabase({ total: { count: 0 }, log: { data: [row] } }))).failures, []);
});

test('new-session quality checks require complete records without demanding fiscal or bipartisan distributions', async () => {
  const supabase = mockSupabase({ fiscal: { data: [] }, bipartisan: { count: 0 } });
  assert.deepEqual((await quality(supabase)).failures, []);
  assert.ok(supabase.calls.every(call => call.filters.some(([field, value]) => field === 'session' && value === '2027-2028')));
  assert.ok(!supabase.calls.some(call => call.fields === 'fiscal_note_size'));
  assert.ok(!supabase.calls.some(call => call.filters.some(([field]) => field === 'bipartisan')));
});

test('quality counts fail closed on errors and null responses instead of passing zero-defect checks', async () => {
  for (const [key, expected] of [['total', 'bill_count_query'], ['titles', 'title_coverage'], ['sponsors', 'sponsor_coverage'], ['party', 'party_coverage']]) {
    for (const result of [{ count: null, error: { message: 'database unavailable' } }, { count: null, error: null }]) {
      const report = await quality(mockSupabase({ [key]: result }));
      assert.ok(report.failures.some(failure => failure.name === expected), `${key} must fail`);
    }
  }
});

test('quality checks still catch incomplete new-session records', async () => {
  for (const [key, count, expected] of [['titles', 1, 'title_coverage'], ['sponsors', 1, 'sponsor_coverage'], ['party', 0, 'party_coverage']]) {
    const report = await quality(mockSupabase({ [key]: { count } }));
    assert.ok(report.failures.some(failure => failure.name === expected));
  }
  const supabase = mockSupabase();
  await quality(supabase);
  assert.match(supabase.calls.find(call => call.or?.startsWith('prime_sponsor.')).or, /is.null.*eq\..*Unknown/);
});

test('quality accepts zero bills only in clean, recent, empty prefiling', async () => {
  const zero = { total: { count: 0 }, log: { data: [cleanRow({ bills_fetched: 0 })] } };
  assert.deepEqual((await quality(mockSupabase(zero))).failures, []);
  for (const latest of [
    cleanRow({ bills_fetched: 0, errors: ['failed'] }),
    cleanRow({ bills_fetched: 0, ran_at: '2026-11-30T08:00:00Z' }),
    cleanRow({ bills_fetched: 1 }),
  ]) {
    const report = await quality(mockSupabase({ ...zero, log: { data: [latest] } }));
    assert.ok(report.failures.some(failure => failure.name === 'bill_count'));
  }
  const activeDate = new Date('2027-01-11T16:00:00Z');
  const report = await quality(mockSupabase({ ...zero, log: { data: [cleanRow({ bills_fetched: 0, ran_at: activeDate.toISOString() })] } }), { now: activeDate });
  assert.ok(report.failures.some(failure => failure.name === 'bill_count'));
});

test('quality rejects failed log reads, missing rows, and zero fetched while bills exist', async () => {
  for (const log of [
    { data: null, error: { message: 'permission denied' } },
    { data: [] },
    { data: [cleanRow({ bills_fetched: 0 })] },
    { data: [cleanRow({ session: '2025-2026' })] },
    { data: [cleanRow({ errors: ['WA API error'] })] },
  ]) assert.ok((await quality(mockSupabase({ log }))).failures.some(failure => failure.name === 'sync_log'));
});

test('mature sessions retain count, fiscal, and bipartisan safety checks', async () => {
  const options = { env: { CURRENT_BIENNIUM: '2025-26', CURRENT_YEAR: '2026' } };
  const mature = { total: { count: 3000 }, party: { count: 3000 }, log: { data: [cleanRow({ session: '2025-2026', bills_fetched: 3000 })] } };
  assert.deepEqual((await quality(mockSupabase(mature), options)).failures, []);
  const lostBills = await quality(mockSupabase({ ...mature, total: { count: 10 }, party: { count: 10 } }), options);
  assert.ok(lostBills.failures.some(failure => failure.name === 'bill_count'));
  const report = await quality(mockSupabase({ ...mature, fiscal: { data: [{ fiscal_note_size: 'none' }] }, bipartisan: { count: 0 } }), options);
  assert.deepEqual(report.failures.map(failure => failure.name), ['fiscal_distribution', 'bipartisan_count']);
  const queryFailure = await quality(mockSupabase({ ...mature, fiscal: { data: null, error: { message: 'failed' } }, bipartisan: { count: null, error: { message: 'failed' } } }), options);
  assert.deepEqual(queryFailure.failures.map(failure => failure.name), ['fiscal_distribution', 'bipartisan_count']);
});

test('empty-session allowances do not extend into the second year or before prefiling opens', async () => {
  for (const date of ['2026-11-30T16:00:00Z', '2028-01-01T16:00:00Z']) {
    const at = new Date(date);
    const row = cleanRow({ ran_at: date, bills_fetched: 0 });
    const sessionEnv = { CURRENT_BIENNIUM: '2027-28' };
    await assert.rejects(freshness(mockFetch([row]), { now: at, env: { ...env, ...sessionEnv } }), /outside prefiling/);
    const report = await quality(mockSupabase({ total: { count: 0 }, log: { data: [row] } }), { now: at, env: sessionEnv });
    assert.ok(report.failures.some(failure => failure.name === 'bill_count'));
  }
});

test('fiscal distribution checks include rows beyond the database response cap', async () => {
  const supabase = mockSupabase({
    total: { count: 3000 }, party: { count: 3000 },
    log: { data: [cleanRow({ session: '2025-2026', bills_fetched: 3000 })] },
    fiscal: request => ({ data: request.range[0] === 0
      ? Array.from({ length: 1000 }, () => ({ fiscal_note_size: 'none' }))
      : [{ fiscal_note_size: 'small' }] }),
  });
  assert.deepEqual((await quality(supabase, { env: { CURRENT_BIENNIUM: '2025-26' } })).failures, []);
  assert.deepEqual(supabase.calls.filter(call => call.range).map(call => call.range), [[0, 999], [1000, 1999]]);
});
