require('dotenv').config();
/**
 * VECTOR | WA — Committee Meetings Sync (Phase 11.1, v2)
 * lib/sync-meetings.js
 *
 * Fetches scheduled committee meetings from the WA Legislature
 * CommitteeMeetingService.asmx and upserts them into
 * committee_meetings + meeting_agenda_items.
 *
 * v2 fixes (2026-04-14):
 *   - Uses AgendaId as natural key (was composite string)
 *   - Second call to GetCommitteeMeetingItems per meeting for agenda bills
 *   - Preserves Pacific local time (no UTC conversion bug)
 *   - Uses CommitteeType as meeting_type
 *   - Skips cancelled meetings
 *
 * Self-contained: scoreBill() and bill pipeline untouched.
 * Idempotent: dedupes on wsl_meeting_id = AgendaId.
 * Dual-writes legacy bills.has_public_hearing / hearing_date for back-compat.
 * Hooks (onMeetingUpsert, onAgendaItemUpsert) reserved for Phase 11.2 alerts.
 */

const { createClient } = require('@supabase/supabase-js');
const fetch = require('node-fetch');
const xml2js = require('xml2js');
const { resolveSyncSession } = require('./sync-session.cjs');

const WA_BASE = process.env.WA_API_BASE || 'https://wslwebservices.leg.wa.gov';
const { session: SESSION } = resolveSyncSession();
const FORWARD_DAYS = parseInt(process.env.MEETING_FORWARD_DAYS || '14', 10);
const BILL_PAGE_SIZE = 1000;

// --- Helpers ----------------------------------------------------------------

async function fetchXML(service, endpoint, params) {
  const url = new URL(`${WA_BASE}/${service}/${endpoint}`);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const res = await fetch(url.toString(), {
    headers: { Accept: 'text/xml' },
    timeout: 15000,
  });
  if (!res.ok) throw new Error(`${endpoint} ${res.status}`);
  const text = await res.text();
  const parser = new xml2js.Parser({ explicitArray: false, ignoreAttrs: true });
  return parser.parseStringPromise(text);
}

const asArray = x => (x === null || x === undefined) ? [] : (Array.isArray(x) ? x : [x]);
const ymd = d => d.toISOString().split('T')[0];

function readCollection(data, root, item) {
  if (!data || !Object.prototype.hasOwnProperty.call(data, root)) {
    throw new Error(`WA API response missing ${root}`);
  }
  return asArray(data[root]?.[item]);
}

// Parse WSL's "2026-04-21T10:00:00" timestamp as-is, no timezone conversion.
// WSL times are Pacific local; Node's Date would convert to UTC. We split the
// string directly to preserve the committee's posted local time.
function splitWslTimestamp(ts) {
  if (!ts || typeof ts !== 'string') return { date: null, time: null };
  const m = ts.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/);
  if (!m) return { date: null, time: null };
  return { date: m[1], time: m[2] };
}

// --- Fetch -------------------------------------------------------------------

async function fetchMeetingsForAgency(agency, beginDate, endDate) {
  const data = await fetchXML('CommitteeMeetingService.asmx', 'GetCommitteeMeetings', {
    agency, beginDate, endDate,
  });
  return readCollection(data, 'ArrayOfCommitteeMeeting', 'CommitteeMeeting');
}

async function fetchMeetingItems(agendaId) {
  const data = await fetchXML('CommitteeMeetingService.asmx', 'GetCommitteeMeetingItems', {
    agendaId,
  });
  // A failed fetch must reject, not masquerade as an intentionally empty
  // agenda: the caller replaces stored items only after this succeeds.
  return readCollection(data, 'ArrayOfCommitteeMeetingItem', 'CommitteeMeetingItem');
}

// --- Parse -------------------------------------------------------------------

function parseMeeting(m) {
  const agendaId = m?.AgendaId;
  if (!agendaId) return null;

  // Skip cancelled
  if (String(m?.Cancelled).toLowerCase() === 'true') return null;

  const committees = asArray(m?.Committees?.Committee);
  const primary = committees[0] || {};
  const agency = m?.Agency || primary?.Agency || '';
  const isJoint = agency === 'Joint' || committees.length > 1;
  const chamber = isJoint ? 'Joint' : (agency === 'House' || agency === 'Senate' ? agency : null);
  if (!chamber) return null;

  const { date: meetingDate, time: meetingTime } = splitWslTimestamp(m?.Date);
  if (!meetingDate) return null;

  const committeeName = primary?.Name || primary?.LongName || '';
  const location = [m?.Room, m?.Building].filter(Boolean).join(', ') || m?.Address || null;

  // meeting_type: use CommitteeType if available, else generic
  const meetingType = m?.CommitteeType || m?.MeetingType || 'Meeting';

  return {
    wsl_meeting_id: String(agendaId),
    agenda_id: agendaId,
    committee_name: committeeName,
    chamber,
    is_joint: isJoint,
    meeting_date: meetingDate,
    meeting_time: meetingTime,
    // meeting_datetime preserved as local timestamp string (no TZ) — Postgres
    // will store as "timestamp with time zone" interpreted in session TZ. For
    // display we use meeting_date + meeting_time, so this is a soft fallback.
    meeting_datetime: `${meetingDate}T${meetingTime || '00:00:00'}`,
    location,
    meeting_type: meetingType,
    // Phase 11.2 — capture agenda PDF / public access link. WSL field names vary
    // across services; try the common ones and leave null if none present.
    agenda_url: m?.AgendaPdfUrl || m?.AgendaUrl || m?.PublicAccessLink || m?.Url || null,
    notes: m?.Notes || null,
    session: SESSION,
  };
}

function parseAgendaItem(item, idx) {
  const billId = (item?.BillId || '').trim();
  const hearingDesc = item?.HearingTypeDescription || item?.HearingType || 'Agenda';
  const desc = item?.ItemDescription || null;
  const order = parseInt(item?.Order, 10);

  return {
    // WSL BillId format is like "1234" or "SB 1234" — normalize to digits
    bill_number: billId ? billId.replace(/\D/g, '') || null : null,
    item_type: hearingDesc,
    description: desc,
    display_order: isNaN(order) ? idx : order,
    has_bill: !!billId,
  };
}

// --- Upsert ------------------------------------------------------------------

// 11.1.1 — generate slug from name + chamber, matching the migration's logic
function slugify(name, chamber) {
  const s = (name || '')
    .toLowerCase()
    .replace(/&/g, 'and')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
  return `${chamber.toLowerCase()}-${s}`.slice(0, 80);
}

// 11.1.1 — auto-create committees row on first-seen so Joint committees (and
// any new committee WSL schedules that isn't in our backfill) have a clickable
// detail page. Idempotent via slug unique constraint.
async function ensureCommittee(supabase, cmap, name, chamber) {
  const key = `${name}|${chamber}`;
  if (cmap.has(key)) return cmap.get(key);
  if (!name || !chamber) return null;

  const slug = slugify(name, chamber);
  const { data, error } = await supabase
    .from('committees')
    .upsert({ name, chamber, slug, agency: chamber, active: true }, { onConflict: 'slug' })
    .select('id')
    .single();
  if (error || !data) {
    throw new Error(`Committee ensure failed for ${key}: ${error?.message || 'no row returned'}`);
  }
  cmap.set(key, data.id);
  return data.id;
}

async function upsertMeetings(supabase, meetings, fetchItems = fetchMeetingItems) {
  // Committee lookup
  const { data: committees, error: committeesError } = await supabase
    .from('committees')
    .select('id, name, chamber');
  if (committeesError) throw new Error(`Committee lookup failed: ${committeesError.message}`);
  const cmap = new Map();
  (committees || []).forEach(c => cmap.set(`${c.name}|${c.chamber}`, c.id));

  // Page through the entire session; PostgREST caps a plain select at 1,000
  // rows, which previously left the remainder of the bills unlinked.
  const billMap = new Map();
  for (let offset = 0; ; offset += BILL_PAGE_SIZE) {
    const { data: bills, error } = await supabase
      .from('bills')
      .select('bill_id, bill_number, chamber')
      .eq('session', SESSION)
      .order('bill_id', { ascending: true })
      .range(offset, offset + BILL_PAGE_SIZE - 1);
    if (error) throw new Error(`Meeting bill lookup failed: ${error.message}`);
    for (const b of bills || []) {
      billMap.set(`${b.bill_number}|${b.chamber}`, b.bill_id);
    }
    if ((bills || []).length < BILL_PAGE_SIZE) break;
  }

  let insertedMeetings = 0;
  let insertedAgenda = 0;
  const upsertedBillIds = new Set();

  let newCommittees = 0;
  for (const m of meetings) {
    // Fetch and parse first. If the upstream request fails, preserve both
    // the previous agenda and its last successful meeting sync timestamp.
    const rawItems = await fetchItems(m.agenda_id);
    const parsed = rawItems.map((item, idx) => parseAgendaItem(item, idx));

    let committeeId = cmap.get(`${m.committee_name}|${m.chamber}`) || null;
    if (!committeeId) {
      committeeId = await ensureCommittee(supabase, cmap, m.committee_name, m.chamber);
      if (committeeId) newCommittees++;
    }

    const { data: row, error: mErr } = await supabase
      .from('committee_meetings')
      .upsert({
        committee_id: committeeId,
        committee_name: m.committee_name,
        chamber: m.chamber,
        is_joint: m.is_joint,
        meeting_date: m.meeting_date,
        meeting_time: m.meeting_time,
        meeting_datetime: m.meeting_datetime,
        location: m.location,
        meeting_type: m.meeting_type,
        agenda_url: m.agenda_url,
        notes: m.notes,
        session: m.session,
        wsl_meeting_id: m.wsl_meeting_id,
        scraped_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }, { onConflict: 'wsl_meeting_id' })
      .select('id')
      .single();

    if (mErr || !row) {
      throw new Error(`Meeting upsert failed for ${m.wsl_meeting_id}: ${mErr?.message || 'no row returned'}`);
    }
    insertedMeetings++;
    await onMeetingUpsert(row.id, m);

    // Replace existing agenda items for this meeting (idempotent)
    const { error: deleteError } = await supabase.from('meeting_agenda_items').delete().eq('meeting_id', row.id);
    if (deleteError) throw new Error(`Agenda replacement failed for ${m.wsl_meeting_id}: ${deleteError.message}`);

    if (parsed.length) {
      const rows = parsed.map(a => {
        const billId = a.bill_number
          ? (billMap.get(`${a.bill_number}|${m.chamber}`) ||
             billMap.get(`${a.bill_number}|House`) ||
             billMap.get(`${a.bill_number}|Senate`) || null)
          : null;
        return {
          meeting_id: row.id,
          bill_id: billId,
          bill_number: a.bill_number,
          item_type: a.item_type,
          description: a.description,
          display_order: a.display_order,
        };
      });
      const { error: aErr } = await supabase.from('meeting_agenda_items').insert(rows);
      if (aErr) throw new Error(`Agenda insert failed for ${m.wsl_meeting_id}: ${aErr.message}`);
      insertedAgenda += rows.length;
      for (const r of rows) {
        if (r.bill_id) upsertedBillIds.add(r.bill_id);
        await onAgendaItemUpsert(r);
      }
    }
  }

  // Dual-write legacy bills.has_public_hearing / hearing_date
  const today = ymd(new Date());
  for (const billId of upsertedBillIds) {
    const { data: next, error: nextError } = await supabase
      .from('meeting_agenda_items')
      .select('committee_meetings!inner(meeting_date)')
      .eq('bill_id', billId)
      .gte('committee_meetings.meeting_date', today)
      .order('committee_meetings(meeting_date)', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (nextError) throw new Error(`Next hearing lookup failed for ${billId}: ${nextError.message}`);
    const nextDate = next?.committee_meetings?.meeting_date || null;
    // No upcoming date is not evidence of a hearing today. Leave the
    // historical bill date in place when there is no future agenda item.
    if (!nextDate) continue;
    const { error: billError } = await supabase
      .from('bills')
      .update({ has_public_hearing: true, hearing_date: new Date(nextDate).toISOString() })
      .eq('bill_id', billId);
    if (billError) throw new Error(`Hearing date update failed for ${billId}: ${billError.message}`);
  }

  return { insertedMeetings, insertedAgenda, linkedBills: upsertedBillIds.size, newCommittees };
}

// --- Phase 11.2 hooks --------------------------------------------------------

async function onMeetingUpsert(/* meetingId, meeting */) {}
async function onAgendaItemUpsert(/* agendaItem */) {}

// --- Main --------------------------------------------------------------------

async function syncCommitteeMeetings(supabaseClient, options = {}) {
  const supabase = supabaseClient ||
    createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

  const today = new Date();
  const end = new Date(today.getTime() + FORWARD_DAYS * 24 * 60 * 60 * 1000);
  const beginDate = ymd(today);
  const endDate = ymd(end);

  console.log(`\n📅 Phase 11.1 — Committee Meetings sync (${beginDate} → ${endDate})`);

  const seen = new Set();
  const allMeetings = [];
  const fetchMeetings = options.fetchMeetings || fetchMeetingsForAgency;
  for (const agency of ['House', 'Senate']) {
    try {
      const raw = await fetchMeetings(agency, beginDate, endDate);
      console.log(`  ${agency}: ${raw.length} scheduled meetings`);
      for (const m of raw) {
        const parsed = parseMeeting(m);
        if (!parsed) continue;
        if (seen.has(parsed.wsl_meeting_id)) continue; // Joint dedup
        seen.add(parsed.wsl_meeting_id);
        allMeetings.push(parsed);
      }
    } catch (e) {
      throw new Error(`${agency} meetings fetch failed: ${e.message}`);
    }
  }

  if (allMeetings.length === 0) {
    console.log('  No meetings found in window.');
    return { insertedMeetings: 0, insertedAgenda: 0, linkedBills: 0 };
  }

  const result = await upsertMeetings(supabase, allMeetings, options.fetchItems);
  console.log(
    `  ✓ Upserted ${result.insertedMeetings} meetings, ` +
    `${result.insertedAgenda} agenda items, ${result.linkedBills} bills linked` +
    (result.newCommittees ? `, ${result.newCommittees} new committee rows` : '')
  );
  return result;
}

module.exports = { syncCommitteeMeetings, upsertMeetings, parseMeeting, parseAgendaItem };

if (require.main === module) {
  syncCommitteeMeetings()
    .then(r => { console.log('\nDone:', r); process.exit(0); })
    .catch(e => { console.error('FAILED:', e); process.exit(1); });
}
