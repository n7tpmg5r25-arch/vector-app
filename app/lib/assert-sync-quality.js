// Post-sync data-quality assertions. A failed query must never look like a
// zero-defect result. Fiscal/bipartisan distributions need a mature baseline.
const { resolveSyncSession } = require('./sync-session.cjs');

const SESSION_THRESHOLDS = {
  '2025-2026': { expectedBills: 3400, tolerance: 0.15 },
};

async function checkSyncQuality({ supabase, env = process.env, now = new Date(), logger = console }) {
  const context = resolveSyncSession(env, now);
  const { session } = context;
  const baseline = SESSION_THRESHOLDS[session];
  const failures = [];
  const pass = (name, detail) => logger.log(`  ✓ ${name}: ${detail}`);
  const fail = (name, detail) => {
    logger.error(`  ✗ ${name}: ${detail}`);
    failures.push({ name, detail });
  };
  const countBills = async (name, filter = query => query) => {
    const { count, error } = await filter(supabase.from('bills')
      .select('*', { count: 'exact', head: true }).eq('session', session));
    if (error || !Number.isInteger(count) || count < 0) {
      fail(name, error ? `query error: ${error.message}` : 'query did not return a valid count');
      return null;
    }
    return count;
  };

  logger.log(`\n[assert-sync-quality] Checking session=${session}\n`);
  const totalBills = await countBills('bill_count_query');
  // Database snapshot/rescore jobs also write sync_log, but do not fetch WA
  // updates. Only importer runs can establish legislative-data freshness.
  const { data: logRows, error: logErr } = await supabase.from('sync_log')
    .select('session, ran_at, errors, bills_fetched, bills_updated, notes')
    .eq('session', session).like('notes', 'sync-v2%')
    .order('ran_at', { ascending: false }).limit(1);
  const latest = !logErr && Array.isArray(logRows) ? logRows[0] : null;
  let cleanSync = false;
  if (logErr) {
    fail('sync_log', `query error: ${logErr.message}`);
  } else if (!latest || latest.session !== session || !latest.notes?.startsWith('sync-v2')) {
    fail('sync_log', `no importer sync_log entry found for session ${session}`);
  } else if (!(latest.errors === null || (Array.isArray(latest.errors) && latest.errors.length === 0))) {
    fail('sync_log', `latest run (${latest.ran_at}) reported errors — ${latest.notes || 'no details'}`);
  } else {
    const ageHours = (now.getTime() - Date.parse(latest.ran_at)) / 36e5;
    if (!Number.isFinite(ageHours) || ageHours < -5 / 60 || ageHours > 26) {
      fail('sync_log', `latest clean run has an invalid or stale timestamp: ${latest.ran_at}`);
    } else if (!Number.isInteger(latest.bills_fetched) || latest.bills_fetched < 0) {
      fail('sync_log', 'latest run did not report a valid bills_fetched count');
    } else if (latest.bills_fetched === 0 && totalBills !== 0) {
      fail('sync_log', `latest run fetched no bills while ${totalBills} bills are stored`);
    } else {
      cleanSync = true;
      pass('sync_log', `clean (${latest.bills_fetched} bills fetched)`);
    }
  }

  if (totalBills === null) return { session, failures };
  if (totalBills === 0) {
    const prefiling = Number(context.year) === context.startYear && context.calendar
      && now >= new Date(context.prefilingOpens) && now < new Date(context.calendar.start);
    if (!baseline && prefiling && cleanSync && latest.bills_fetched === 0) {
      pass('bill_count', 'prefiling is open; a clean sync confirms no bills have been filed yet');
    } else {
      fail('bill_count', 'no bills stored; only a clean, empty prefiling sync is allowed');
    }
    return { session, failures };
  }

  if (baseline) {
    const lo = Math.floor(baseline.expectedBills * (1 - baseline.tolerance));
    const hi = Math.ceil(baseline.expectedBills * (1 + baseline.tolerance));
    if (totalBills < lo || totalBills > hi) {
      fail('bill_count', `${totalBills} bills outside tolerance [${lo}..${hi}]`);
    } else {
      pass('bill_count', `${totalBills} bills in [${lo}..${hi}]`);
    }
  } else {
    pass('bill_count', `${totalBills} bills (new session, no baseline yet)`);
  }

  const coverage = (name, count, minimum, present = false) => {
    if (count === null) return;
    if (count > totalBills) {
      fail(name, `query count ${count} exceeds total bills ${totalBills}`);
      return;
    }
    const pct = present ? count / totalBills : 1 - count / totalBills;
    if (pct < minimum) {
      fail(name, `${(pct * 100).toFixed(2)}% coverage (need ≥${minimum * 100}%)`);
    } else {
      pass(name, `${(pct * 100).toFixed(2)}% coverage`);
    }
  };
  coverage('title_coverage', await countBills('title_coverage', q => q.or('title.is.null,title.eq.')), 0.99);
  coverage('sponsor_coverage', await countBills('sponsor_coverage', q => q.or('prime_sponsor.is.null,prime_sponsor.eq.,prime_sponsor.eq.Unknown')), 0.99);
  coverage('party_coverage', await countBills('party_coverage', q => q.in('prime_party', ['D', 'R'])), 0.95, true);

  if (baseline) {
    // Supabase's default row cap can hide fiscal variation in later bills.
    const distinct = new Set();
    let fiscalFailed = false;
    for (let offset = 0; offset < totalBills; offset += 1000) {
      const { data, error } = await supabase.from('bills').select('fiscal_note_size')
        .eq('session', session).order('bill_id').range(offset, offset + 999);
      if (error || !Array.isArray(data)) {
        fail('fiscal_distribution', error ? `query error: ${error.message}` : 'query returned no data');
        fiscalFailed = true;
        break;
      }
      data.forEach(row => { if (typeof row.fiscal_note_size === 'string' && row.fiscal_note_size) distinct.add(row.fiscal_note_size); });
      if (distinct.size >= 2 || data.length < 1000) break;
    }
    if (!fiscalFailed) {
      if (distinct.size < 2) fail('fiscal_distribution', `only ${distinct.size} distinct values (need ≥2)`);
      else pass('fiscal_distribution', `${distinct.size} distinct values`);
    }
    const bipartisan = await countBills('bipartisan_count', q => q.eq('bipartisan', true));
    if (bipartisan !== null) {
      if (bipartisan < 1) fail('bipartisan_count', 'no bipartisan bills — party enrichment may be broken');
      else pass('bipartisan_count', `${bipartisan} bipartisan bills`);
    }
  } else {
    pass('distribution_checks', 'fiscal and bipartisan baselines are not established for this session yet');
  }
  return { session, failures };
}

async function main() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    throw new Error('SUPABASE_URL and SUPABASE_SERVICE_KEY must be set');
  }
  const { createClient } = require('@supabase/supabase-js');
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY,
    { auth: { persistSession: false } });
  const { failures } = await checkSyncQuality({ supabase });
  if (failures.length) {
    console.error(`\nFAILED: ${failures.length} data-quality assertion(s) did not pass`);
    process.exitCode = 1;
  } else {
    console.log('\nAll data-quality assertions passed.');
  }
}

if (require.main === module) {
  main().catch(error => { console.error('FATAL assertion script error:', error.message); process.exitCode = 2; });
}

module.exports = { checkSyncQuality };
