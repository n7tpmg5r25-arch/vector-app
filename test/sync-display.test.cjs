const test = require('node:test');
const assert = require('node:assert/strict');
const { formatSyncTimestamp, readLatestImport, formatLegislativeDate } = require('../app/lib/sync-display.cjs');

test('freshness changes calendar-day wording across Pacific midnight and DST', () => {
  const ran = '2026-12-19T23:00:00Z';
  assert.match(formatSyncTimestamp(ran, new Date('2026-12-20T07:59:59Z')).copy, /today \(Dec 19\)/);
  assert.match(formatSyncTimestamp(ran, new Date('2026-12-20T08:00:00Z')).copy, /yesterday \(Dec 19\)/);
  assert.match(formatSyncTimestamp('2027-03-14T08:00:00Z', new Date('2027-03-15T07:00:00Z')).copy, /yesterday/);
  assert.match(formatSyncTimestamp(ran, new Date('2026-12-23T23:00:00Z')).copy, /96 hours ago/);
  assert.equal(formatSyncTimestamp('invalid'), null);
});

test('only active-session imports establish freshness; latest failures are retained', async () => {
  const rows = [
    { session: '2027-2028', ran_at: '2026-12-20T23:00:00Z', notes: 'snapshot', errors: null },
    { session: '2025-2026', ran_at: '2026-12-20T22:00:00Z', notes: 'sync-v2', errors: null },
    { session: '2027-2028', ran_at: '2026-12-20T21:00:00Z', notes: 'sync-v2 failed', errors: ['source unavailable'] },
    { session: '2027-2028', ran_at: '2026-12-20T20:00:00Z', notes: 'sync-v2', errors: null },
  ];
  function db(error) {
    let data = rows;
    const q = { select() { return q; }, eq(k,v) { data=data.filter(r=>r[k]===v); return q; },
      like(k,v) { data=data.filter(r=>r[k].startsWith(v.replace(/%$/, ''))); return q; },
      order(k) { data=data.slice().sort((a,b)=>b[k].localeCompare(a[k])); return q; },
      limit(n) { data=data.slice(0,n); return q; }, then(resolve,reject) { return Promise.resolve({data,error}).then(resolve,reject); } };
    return { from(table) { assert.equal(table,'sync_log'); return q; } };
  }
  assert.deepEqual(await readLatestImport(db(), '2027-2028'), rows[2]);
  await assert.rejects(readLatestImport(db({ message: 'offline' }), '2027-2028'), /Could not verify/);
});

test('legislative calendar dates retain their source day in every viewer timezone', () => {
  const original = process.env.TZ;
  try {
    for (const tz of ['America/Los_Angeles', 'Asia/Tokyo', 'UTC']) {
      process.env.TZ=tz;
      assert.equal(formatLegislativeDate('2026-12-07T00:00:00.000Z'), 'Dec 7, 2026');
      assert.equal(formatLegislativeDate('2027-01-12'), 'Jan 12, 2027');
      assert.equal(formatLegislativeDate('2027-02-30'), '—');
      assert.equal(formatLegislativeDate(null), '—');
    }
  } finally { if(original === undefined) delete process.env.TZ; else process.env.TZ=original; }
});
