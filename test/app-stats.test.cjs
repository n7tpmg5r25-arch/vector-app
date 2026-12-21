const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const source = fs.readFileSync(path.join(__dirname, '../app/lib/app-stats.js'), 'utf8')
const helpers = import(`data:text/javascript;base64,${Buffer.from(source.replace("'./source-test-bills.cjs'", JSON.stringify(pathToFileURL(path.resolve(__dirname, '../app/lib/source-test-bills.cjs')).href))).toString('base64')}`)

function fakeDb(rows, { errorOnOffset, countError } = {}) {
  const queries = []
  return {
    queries,
    from(table) {
      const query = { table, steps: [] }
      queries.push(query)
      const builder = {}
      for (const method of ['select', 'eq', 'or', 'not', 'neq', 'order', 'range']) {
        builder[method] = (...args) => { query.steps.push([method, ...args]); return builder }
      }
      builder.then = (resolve, reject) => {
        let data = rows.slice()
        for (const [method, field, value] of query.steps) {
          if (method === 'eq') data = data.filter(row => row[field] === value)
          if (method === 'neq') data = data.filter(row => row[field] !== value)
          if (method === 'not') data = data.filter(row => row[field] != null)
          if (method === 'order') data.sort((a, b) => String(a[field]).localeCompare(String(b[field])))
        }
        const count = data.length
        const range = query.steps.find(step => step[0] === 'range')
        if (range) data = data.slice(range[1], range[2] + 1)
        const error = (range && range[1] === errorOnOffset) || (!range && countError)
          ? { message: 'Read failed' } : null
        return Promise.resolve({ data: error ? null : data, count: error ? null : count, error }).then(resolve, reject)
      }
      return builder
    },
  }
}
const bill = overrides => ({ bill_id: '2027-2028-HB-1001', session: '2027-2028', legislation_type: 'bill', category: 'Education', final_score: 40, ...overrides })

test('calibration totals remain fixed to the trained cohort when a new biennium appears', async () => {
  const { fetchTotalScoredBills, CALIBRATION_SESSIONS } = await helpers
  const db = fakeDb([
    bill({ session: '2021-2022' }), bill({ session: '2023-2024' }), bill({ session: '2025-2026' }),
    bill(), bill({ session: '2025-2026', legislation_type: 'resolution' }),
  ])
  const result = await fetchTotalScoredBills(db)
  assert.equal(result.total, 3)
  assert.equal(result.ok, true)
  assert.deepEqual(result.biennia, ['2021-2022', '2023-2024', '2025-2026'])
  assert.deepEqual(CALIBRATION_SESSIONS, result.biennia)
  assert.equal(db.queries.some(q => q.steps.some(step => step[1] === 'session' && step[2] === '2027-2028')), false)
  assert.equal((await fetchTotalScoredBills(db, ['2027-2028'])).total, 1)
  assert.equal((await fetchTotalScoredBills(fakeDb([], { countError: true }))).ok, false)
})

test('issue heat averages only scored bills from the viewed session', async () => {
  const { fetchSessionIssueHeat } = await helpers
  const db = fakeDb([
    bill({ final_score: 0 }), bill({ final_score: 40 }),
    bill({ category: 'Health', final_score: 60 }),
    bill({ session: '2025-2026', final_score: 99 }),
    bill({ legislation_type: 'resolution', final_score: 99 }),
    bill({ final_score: null }), bill({ category: null, final_score: 99 }),
    bill({ category: 'Other', final_score: 99 }),
  ])
  const result = await fetchSessionIssueHeat(db, '2027-2028')
  assert.equal(result.error, null)
  assert.deepEqual(result.data, [
    { category: 'Health', total_bills: 1, avg_score: 60 },
    { category: 'Education', total_bills: 2, avg_score: 20 },
  ])
  assert.deepEqual((await fetchSessionIssueHeat(db, '2025-2026')).data, [
    { category: 'Education', total_bills: 1, avg_score: 99 },
  ])
})

test('issue heat includes bills beyond the API row cap and scopes every page', async () => {
  const { fetchSessionIssueHeat } = await helpers
  const rows = Array.from({ length: 1000 }, (_, i) => bill({ bill_id: String(i).padStart(4, '0'), final_score: 20 }))
  rows.push(bill({ bill_id: '9999', category: 'Health', final_score: 80 }))
  const db = fakeDb(rows)
  const result = await fetchSessionIssueHeat(db, '2027-2028')
  assert.equal(result.data[0].category, 'Health')
  assert.equal(result.data[1].total_bills, 1000)
  assert.equal(db.queries.length, 2)
  for (const query of db.queries) {
    assert.ok(query.steps.some(step => step[0] === 'eq' && step[1] === 'session' && step[2] === '2027-2028'))
    assert.ok(query.steps.some(step => step[0] === 'eq' && step[1] === 'legislation_type' && step[2] === 'bill'))
  }
})

test('a later page failure never presents a partial category average as complete', async () => {
  const { fetchSessionIssueHeat } = await helpers
  const rows = Array.from({ length: 1001 }, (_, i) => bill({ bill_id: String(i).padStart(4, '0') }))
  const result = await fetchSessionIssueHeat(fakeDb(rows, { errorOnOffset: 1000 }), '2027-2028')
  assert.equal(result.data, null)
  assert.equal(result.error.message, 'Read failed')
  const db = fakeDb([])
  assert.ok((await fetchSessionIssueHeat(db, '')).error)
  assert.equal(db.queries.length, 0)
  assert.deepEqual(await fetchSessionIssueHeat(db, '2027-2028'), { data: [], error: null })
})
