const test = require('node:test');
const assert = require('node:assert/strict');
const modulePromise = import('../app/lib/calendar-feed.mjs');
const session = '2027-2028';
const now = new Date('2027-01-12T08:00:00Z');
function hearing(id, date = '2027-01-13', billSession = session) {
  return { id: `meeting:${id}`, bill_id: id, session: billSession, hearing_date: date,
    hearing_time: null, committee_name: 'Education',
    bills: { bill_id: id, bill_number: '1001', chamber: 'House', session: billSession, title: 'Education' } };
}
function fixture(overrides = {}) {
  const queries = [];
  const options = { url: 'https://example.supabase.co', publicKey: 'public-key', session, allowedSessions: [session, '2025-2026'], now,
    createClient(url, key, config) {
      assert.equal(key, 'public-key');
      assert.equal(config.global.headers.Authorization, 'Bearer test-token');
      return { auth: { async getUser(token) { assert.equal(token, 'test-token'); return { data: { user: { id: 'user-1' } }, error: null }; } },
        from(table) { const query = [table]; queries.push(query); return {
          select() { return this; }, eq(...args) { query.push(['eq', ...args]); return this; },
          is(...args) { query.push(['is', ...args]); return this; }, order() { return this; },
          async range() { return { data: [{ bill_id: 'watched' }], error: null }; },
        }; },
      };
    },
    async loadHearings(db, requested, requestedNow) {
      assert.equal(requested, session); assert.equal(requestedNow, now);
      return { hearings: [hearing('watched'), hearing('unwatched'), hearing('past', '2027-01-10'), hearing('old', '2027-01-13', '2025-2026')] };
    }, ...overrides,
  };
  return { queries, options };
}
const request = suffix => new Request(`https://example.com/api/calendar/hearings.ics${suffix || '?token=test-token'}`);

test('calendar authentication and session failures are private, without querying data', async () => {
  const { calendarFeed } = await modulePromise;
  const { options } = fixture({ createClient() { throw Error('should not run'); } });
  for (const [suffix, status] of [['?', 401], ['?token=test-token&session=2099-2100', 400]]) {
    const response = await calendarFeed(request(suffix), options);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
  }
});

test('authenticated feed exports only upcoming selected-session meetings with real all-day bounds', async () => {
  const { calendarFeed } = await modulePromise;
  const { options } = fixture();
  const response = await calendarFeed(request(), options);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const content = await response.text();
  assert.equal((content.match(/BEGIN:VEVENT/g) || []).length, 2);
  assert.match(content, /DTSTART;VALUE=DATE:20270113\r\nDTEND;VALUE=DATE:20270114/);
  assert.ok(!content.includes('LOCATION:'));
  assert.ok(!content.includes('test-token'));
});

test('watchlist feed is RLS-scoped to the verified user and excludes team lists', async () => {
  const { calendarFeed } = await modulePromise;
  const { options, queries } = fixture({ watchedOnly: true });
  const response = await calendarFeed(request(), options);
  assert.equal(response.status, 200);
  const content = await response.text();
  assert.equal((content.match(/BEGIN:VEVENT/g) || []).length, 1);
  assert.deepEqual(queries, [['tracked_bills', ['eq', 'user_id', 'user-1'], ['is', 'client_id', null]]]);
});

test('failed schedule reads return retryable errors, never empty success calendars', async () => {
  const { calendarFeed } = await modulePromise;
  const { options } = fixture({ async loadHearings() { throw Error('offline'); } });
  const response = await calendarFeed(request(), options);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  assert.ok(!(await response.text()).includes('BEGIN:VCALENDAR'));
});

test('expired calendar tokens are rejected before any schedule read', async () => {
  const { calendarFeed } = await modulePromise;
  let loaded = false;
  const { options } = fixture({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: null }, error: Error('expired') }) } }),
    async loadHearings() { loaded = true; } });
  const response = await calendarFeed(request(), options);
  assert.equal(response.status, 401);
  assert.equal(loaded, false);
});
