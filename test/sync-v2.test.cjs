const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { resolveSyncSession } = require('../app/lib/sync-session.cjs');

const source = fs.readFileSync(path.join(__dirname, '../app/lib/sync-v2.js'), 'utf8');
const bill = {
  Biennium: '2027-28', BillNumber: '1001', BillId: 'HB 1001', OriginalAgency: 'House',
  ShortLegislationType: { ShortLegislationType: 'B' },
  LongDescription: 'Concerning school meals.', IntroducedDate: '2026-12-07T08:00:00',
  CurrentStatus: { Status: 'H Prefiled', HistoryLine: 'Prefiled for introduction.', ActionDate: '2026-12-07T08:00:00' },
};

// Run the production source with only its network/database boundaries replaced.
// This keeps rollover/failure regressions runnable before npm ci in Actions.
function harness({ now = '2026-12-07T16:00:00Z', env = {}, api, database, main = false, meetingError } = {}) {
  const requests = [];
  const writes = [];
  class FixedDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return new Date(now).getTime(); }
  }
  const processStub = { env: { CURRENT_BIENNIUM: '2027-28', CURRENT_YEAR: '2027', ...env } };
  const moduleStub = { exports: {} };
  const defaultApi = url => {
    const endpoint = url.pathname.split('/').pop();
    if (endpoint === 'GetPrefiledLegislation') return { ArrayOfLegislation: { Legislation: bill } };
    if (endpoint === 'GetLegislationByYear') return { ArrayOfLegislationInfo: { LegislationInfo: bill } };
    if (endpoint === 'GetLegislation') return { ArrayOfLegislation: { Legislation: bill } };
    if (endpoint === 'GetSponsors' && url.pathname.includes('SponsorService')) return { ArrayOfMember: '' };
    if (endpoint === 'GetSponsors') return { ArrayOfSponsor: { Sponsor: { Id: '1', FirstName: 'Test', LastName: 'Sponsor', Type: 'Primary', Party: 'D' } } };
    if (endpoint === 'GetHearings') return { ArrayOfHearing: '' };
    if (endpoint === 'GetLegislativeStatusChangesByBillId') return { ArrayOfLegislativeStatus: '' };
    if (endpoint === 'GetAmendmentsForBiennium') return { ArrayOfAmendment: '' };
    if (endpoint === 'GetRollCalls') return { ArrayOfRollCall: '' };
    if (endpoint === 'GetCommittees') return { ArrayOfCommittee: '' };
    throw new Error(`Unexpected endpoint ${endpoint}`);
  };
  const client = {
    from(table) {
      const query = { table, action: 'read' };
      const chain = {};
      for (const method of ['select', 'eq', 'in', 'not', 'range', 'gte', 'lte', 'single', 'order', 'limit']) {
        chain[method] = (...args) => { query[method] = args; return chain; };
      }
      for (const action of ['insert', 'upsert', 'update', 'delete']) {
        chain[action] = (value, options) => { Object.assign(query, { action, value, options }); return chain; };
      }
      chain.then = (resolve, reject) => {
        if (query.action !== 'read') writes.push({ ...query });
        const result = database?.(query) ?? { data: [], error: null };
        return Promise.resolve(result).then(resolve, reject);
      };
      return chain;
    },
  };
  function requireStub(name) {
    if (name === './source-test-bills.cjs') return require('../app/lib/source-test-bills.cjs');
    if (name === './session-roster.cjs') return require('../app/lib/session-roster.cjs');
    if (name === 'dotenv') return { config() {} };
    if (name === '@supabase/supabase-js') return { createClient: () => client };
    if (name === './sync-session.cjs') return { resolveSyncSession: () => resolveSyncSession(processStub.env, new FixedDate()) };
    if (name === 'node-fetch') return async urlString => {
      const url = new URL(urlString);
      requests.push(url);
      const payload = api ? await api(url, defaultApi) : defaultApi(url);
      return { ok: true, text: async () => JSON.stringify(payload) };
    };
    if (name === 'xml2js') return { Parser: class { async parseStringPromise(text) { return JSON.parse(text); } } };
    if (name === './sync-meetings') return { syncCommitteeMeetings: async () => {
      if (meetingError) throw new Error(meetingError);
      return { insertedMeetings: 0, insertedAgenda: 0, linkedBills: 0 };
    } };
    throw new Error(`Unexpected require ${name}`);
  }
  requireStub.main = main ? moduleStub : {};
  const context = vm.createContext({
    require: requireStub, module: moduleStub, process: processStub, Date: FixedDate,
    URL, AbortController, console: { log() {}, warn() {}, error() {} },
    setTimeout(fn, milliseconds) { if (milliseconds < 10000) queueMicrotask(fn); return 1; },
    clearTimeout() {},
  });
  vm.runInContext(source + '\nmodule.exports.testOnly = { getAllBillsSummary, getStatusChanges, getLegislation, getSponsors, getHearings };', context);
  return { ...moduleStub.exports, requests, writes, process: processStub };
}

test('December prefiling uses the dedicated feed, correct session, and cached bill details', async () => {
  const h = harness();
  const inventory = await h.testOnly.getAllBillsSummary();
  assert.equal(inventory.length, 1);
  assert.equal(h.requests.length, 1);
  assert.equal(h.requests[0].pathname.split('/').pop(), 'GetPrefiledLegislation');
  const result = await h.processBill(inventory[0], {}, 'pre_filing', new Map(), new Map(), new Map());
  assert.equal(result.billRecord.bill_id, '2027-2028-1001');
  assert.equal(result.billRecord.status, 'H Prefiled');
  assert.equal(result.billRecord.last_action, 'Prefiled for introduction.');
  assert.equal(result.billRecord.title, bill.LongDescription);
  assert.equal(result.billRecord.introduction_year, 2027);
  assert.equal(h.requests.some(url => url.pathname.endsWith('/GetLegislation')), false);
  const statusUrl = h.requests.find(url => url.pathname.endsWith('/GetLegislativeStatusChangesByBillId'));
  assert.equal(statusUrl.searchParams.get('beginDate'), '2026-12-07');
  assert.equal(statusUrl.searchParams.get('endDate'), '2026-12-07T16:00:00.000Z');
  assert.equal(h.requests.find(url => url.pathname.endsWith('/GetHearings')).pathname,
    '/LegislationService.asmx/GetHearings');
});

test('first-year inventory never requests the future second year and filters the global prefile feed', async () => {
  const h = harness({ now: '2027-01-20T16:00:00Z', api: (url, fallback) => {
    if (url.pathname.endsWith('/GetPrefiledLegislation')) return { ArrayOfLegislation: { Legislation: [bill, { ...bill, Biennium: '2029-30', BillNumber: '1002' }] } };
    return fallback(url);
  } });
  assert.equal((await h.testOnly.getAllBillsSummary()).length, 1);
  const yearRequests = h.requests.filter(url => url.pathname.endsWith('/GetLegislationByYear'));
  assert.equal(yearRequests.length, 1);
  assert.equal(yearRequests[0].search, '?year=2027');
});

test('memorial and resolution sponsor requests preserve the API bill identifier', async () => {
  const h = harness();
  const memorial = { ...bill, BillId: 'HJM 4000', BillNumber: '4000', ShortLegislationType: { ShortLegislationType: 'JM' } };
  const { billRecord } = await h.processBill({ ...memorial, _prefiledLegislation: memorial }, {}, 'pre_filing', new Map(), new Map(), new Map());
  const sponsorUrl = h.requests.find(url => url.pathname === '/LegislationService.asmx/GetSponsors');
  assert.equal(sponsorUrl.searchParams.get('billId'), 'HJM 4000');
  assert.equal(billRecord.legislation_type, 'joint_memorial');
});

test('second-year inventory includes both session years without duplicate bill records', async () => {
  const h = harness({ now: '2028-01-20T16:00:00Z', env: { CURRENT_YEAR: '2028' } });
  assert.equal((await h.testOnly.getAllBillsSummary()).length, 1);
  assert.deepEqual(h.requests.filter(url => url.pathname.endsWith('/GetLegislationByYear')).map(url => url.search), ['?year=2027', '?year=2028']);
});

test('an empty prefile feed records a successful check without fabricating bills', async () => {
  const h = harness({ api: () => ({ ArrayOfLegislation: '' }) });
  const result = await h.runSync();
  assert.equal(result.billsFetched, 0);
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].table, 'sync_log');
  assert.equal(h.writes[0].value.errors, null);
  assert.match(h.writes[0].value.notes, /^sync-v2/);
});

test('inventory errors are logged and rejected; no bills are written', async () => {
  const h = harness({ api: () => { throw new Error('upstream unavailable'); } });
  await assert.rejects(h.runSync(), /GetPrefiledLegislation: upstream unavailable/);
  assert.equal(h.writes.length, 1);
  assert.equal(h.writes[0].table, 'sync_log');
  assert.match(h.writes[0].value.errors[0].err, /upstream unavailable/);
  assert.match(h.writes[0].value.notes, /^sync-v2/);
});

test('unexpected XML response shapes are failures, not empty inventories', async () => {
  const h = harness({ api: () => ({ Error: 'service unavailable' }) });
  await assert.rejects(h.runSync(), /missing ArrayOfLegislation/);
});

for (const endpoint of ['GetLegislation', 'GetSponsors', 'GetLegislativeStatusChangesByBillId']) {
  test(`a required ${endpoint} failure cannot overwrite an existing bill`, async () => {
    const h = harness({ now: '2027-01-20T16:00:00Z', api: (url, fallback) => {
      if (url.pathname.endsWith('/GetPrefiledLegislation')) return { ArrayOfLegislation: '' };
      if (url.pathname.endsWith(`/${endpoint}`) && url.pathname.includes('LegislationService')) throw new Error('upstream unavailable');
      return fallback(url);
    } });
    await assert.rejects(h.runSync(), new RegExp(`Sync incomplete:.*${endpoint}`));
    assert.equal(h.writes.filter(write => write.table === 'bills').length, 0);
    assert.equal(h.writes.find(write => write.table === 'sync_log').value.errors.length, 1);
  });
}

test('missing bill details fail before scoring default data', async () => {
  const h = harness({ api: () => ({ ArrayOfLegislation: '' }) });
  await assert.rejects(h.testOnly.getLegislation('1001'), /no details returned/);
});

test('database bill-write failures reject the run and are recorded', async () => {
  const h = harness({ database: query => query.table === 'bills' && query.action === 'upsert'
    ? { error: { message: 'database read only' } } : undefined });
  await assert.rejects(h.runSync(), /Sync incomplete:.*database read only/);
  assert.equal(h.writes.find(write => write.table === 'sync_log').value.bills_updated, 0);
});

test('sync-log write failures reject an otherwise valid empty-prefile run', async () => {
  const h = harness({ api: () => ({ ArrayOfLegislation: '' }), database: query => query.table === 'sync_log'
    ? { error: { message: 'permission denied' } } : undefined });
  await assert.rejects(h.runSync(), /sync_log insert failed: permission denied/);
});

test('meeting failures are included in the run errors', async () => {
  const h = harness({ meetingError: 'meeting feed unavailable' });
  await assert.rejects(h.runSync(), /Sync incomplete:.*meeting feed unavailable/);
  assert.equal(h.writes.find(write => write.table === 'sync_log').value.errors[0].phase, 'meetings');
});

test('an empty prefile inventory still refreshes meetings and reports a meeting failure', async () => {
  const h = harness({ api: () => ({ ArrayOfLegislation: '' }), meetingError: 'meeting feed unavailable' });
  await assert.rejects(h.runSync(), /Sync incomplete:.*meeting feed unavailable/);
  assert.equal(h.writes.find(write => write.table === 'sync_log').value.errors[0].phase, 'meetings');
});

test('amendment upserts refresh status instead of ignoring previously seen amendments', async () => {
  const h = harness({ api: (url, fallback) => url.pathname.endsWith('/GetAmendmentsForBiennium')
    ? { ArrayOfAmendment: { Amendment: { Name: '1001 AMH 1', FloorAction: 'Adopted', FloorActionDate: '2026-12-07T10:00:00' } } }
    : fallback(url) });
  await h.runSync();
  const amendmentWrite = h.writes.find(write => write.table === 'amendments');
  assert.equal(amendmentWrite.options.ignoreDuplicates, undefined);
  assert.equal(amendmentWrite.value[0].adopted, true);
});

test('amendment adoption distinguishes NOT ADOPTED from successful floor actions', async () => {
  const actions = ['NOT ADOPTED', 'ADOPTED', 'SENATE ADOPTED', 'HOUSE ADOPTED', 'ADOPTED AS AMENDED', 'WITHDRAWN'];
  const h = harness({ api: (url, fallback) => url.pathname.endsWith('/GetAmendmentsForBiennium')
    ? { ArrayOfAmendment: { Amendment: actions.map((action, i) => ({ Name: `1001 AMH ${i}`, FloorAction: action })) } }
    : fallback(url) });
  await h.runSync();
  const adoption = h.writes.find(write => write.table === 'amendments').value.map(row => row.adopted);
  assert.deepEqual(Array.from(adoption), [false, true, true, true, true, false]);
});

test('the command-line entry point sets a nonzero exit code on failure', async () => {
  const h = harness({ main: true, api: () => { throw new Error('upstream unavailable'); } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.process.exitCode, 1);
});


test('source test placeholders are skipped before sponsor requests, scoring, and writes', async () => {
  const h = harness();
  const placeholder = { ...bill, BillNumber: '3050', BillId: 'HB 3050', LongDescription: 'Testing Bill 1' };
  const result = await h.processBill({ ...placeholder, _prefiledLegislation: placeholder }, {}, 'pre_filing', new Map(), new Map(), new Map());
  assert.equal(result, null);
  assert.equal(h.requests.length, 0);
  assert.equal(h.writes.length, 0);
  const realBill = { ...placeholder, LongDescription: 'Concerning medical testing standards.' };
  const accepted = await h.processBill({ ...realBill, _prefiledLegislation: realBill }, {}, 'pre_filing', new Map(), new Map(), new Map());
  assert.equal(accepted.billRecord.title, realBill.LongDescription);
});

test('chair metadata uses the bill chamber and clears unknown roles without changing scores', async () => {
  const h = harness();
  const raw = { ...bill, _prefiledLegislation: { ...bill, CurrentStatus: { ...bill.CurrentStatus, CommitteeName: 'Transportation' } } };
  const map = new Map([
    ['house|transportation', { chair: 'Another Sponsor', party: 'D', chamber: 'House' }],
    ['senate|transportation', { chair: 'Test Sponsor', party: 'R', chamber: 'Senate' }],
  ]);
  const withChairs = (await h.processBill(raw, {}, 'pre_filing', new Map(), map, new Map())).billRecord;
  const withoutChairs = (await h.processBill(raw, {}, 'pre_filing', new Map(), new Map(), new Map())).billRecord;
  assert.equal(withChairs.chair_alignment, 'aligned');
  assert.equal(withChairs.is_committee_chair, false);
  assert.equal(withoutChairs.chair_alignment, null);
  assert.equal(withoutChairs.is_committee_chair, false);
  assert.equal(withChairs.final_score, withoutChairs.final_score);
  assert.equal(withChairs.trajectory_score, withoutChairs.trajectory_score);
});
