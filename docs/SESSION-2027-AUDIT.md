# 2027–2028 transition audit

Reviewed December 16, 2026, America/Los_Angeles. This audit touches Public and Registered surfaces; existing Team authorization and RLS boundaries are retained. The frozen `scoreBill()` implementation is unchanged.

## Legislators

The live database's `legislator_party_history` had **zero rows for 2027–2028**. The member statistics view starts from bill sponsors, so it omitted incoming legislators with no bills and supplied incomplete identity fields for others.

The personal app now includes a reviewed incoming roster of **147 members: 98 House, 49 Senate**, with two representatives and one senator per district. It merges session bill statistics into that roster, includes zero-bill members, adds 2026 general-election information, and excludes outgoing members from the incoming directory while retaining their historical/Career views. New members receive profile pages, published contact details, and announced committee assignments; missing biography text and photographs are not fabricated.

The December 16 official SponsorService response had 150 entries. Reconciliation produced the same 147-member roster without identity, party, chamber, or district differences from the reviewed snapshot. Corrections exclude outgoing Cyndy Jacobsen and Steve Conway and a historical Chris Kilduff entry; Nikki Torres is assigned to her newly elected District 8. Colin Hastings's appointment is recorded separately from Skyler Rude's election result. Chamber changes are preserved.

Sources and the reason for each correction are in `app/lib/data/session-2027-2028.json`:

- [Official 2027 House members-elect](https://leg.wa.gov/media/5vybffd4/new-member-elect_house-2027.pdf)
- [Official 2027 Senate members-elect](https://leg.wa.gov/media/ihyfgoxt/new-member-elect_senate-2027.pdf)
- [Official sponsor roster](https://wslwebservices.leg.wa.gov/SponsorService.asmx/GetSponsors?biennium=2027-28)
- [Certified 2026 election results](https://results.votewa.gov/cdn/results/washington/export-20261103.json)
- [Hastings appointment report](https://www.spokesman.com/stories/2026/dec/02/southeast-wa-commissioners-select-hastings-to-fill/)

The roster importer now resolves the correct session, validates completeness before writing, and upserts stable member IDs. It retains historical records and no longer applies present-day party affiliation across historical votes. Bio enrichment reads the roster instead of requiring a prior roll-call vote. Historical chamber-change duplicates retain the previous importer's last-row behavior.

## Committees

The dated Legislature API still exposes the outgoing committee structure; the previous importer called an undated active-members endpoint while labeling the rows 2027–2028. Existing imported seats also lacked stable member IDs. The separate `committee_members` table used by detail pages was empty.

The reviewed directory now contains **32 announced standing committees: 18 House, 14 Senate**, with **166 announced assignments** (165 legislator IDs plus the lieutenant governor). This is a partial set of published assignments, not a complete final roster. Senate assignments await the January 11 vote. The four standing assignments in Tarra Simmons's December 14 announcement are included; its joint select committee is outside this standing-committee directory.

- [House committee leadership, December 7](https://housedemocrats.wa.gov/blog/2026/12/07/house-democrats-name-committee-leadership-for-2027-28/)
- [Senate Democratic proposed membership](https://senatedemocrats.wa.gov/wp-content/uploads/2026/11/StandingCommitteeMembership2027.pdf)
- [Senate Republican committee leaders](https://src.wastateleg.org/blog/blog/senate-republicans-announce-committee-leaders-for-2027-legislative-session/)
- [Simmons assignments, December 14](https://housedemocrats.wa.gov/blog/2026/12/14/rep-tarra-simmons-announces-committee-assignments-for-2027-legislative-session/)

Directory and detail pages now include newly named committees before they receive bills, display sourced announced roles, scope meetings and memberships to the selected session, and prevent older committee URLs from displaying outgoing roles as current. House/Senate/Joint filters, asynchronous selection guards, and distinct loading/error/empty states were checked and corrected.

The importer uses dated endpoints. Until the new structure is published, it imports only the reviewed announcements. It validates sources before writing, upserts stable IDs, then removes superseded rows by exact ID within the selected session. Cleanup reads beyond the database's 1,000-row cap. A source or upsert failure does not empty existing memberships. The nightly workflow refreshes members and committees after the bill/alert/Radar steps, so a directory failure cannot prevent bill processing.

## App and session behavior

- Shared UI and sync calendar rolls over at **December 7, 2026, Pacific midnight**, the published prefiling date.
- The 2027 clock uses January 11–April 25, inclusive: 105 calendar days. Pacific time, DST, annual interim, and the second annual session are covered by tests.
- [2027 cutoff dates](https://leg.wa.gov/media/zbwkvfyi/draft-2027-cutoff-calendar-draft.pdf) are labeled **draft**, including separate policy, fiscal, and floor cutoffs. No unpublished 2028 cutoff is presented as official.
- The 2028 window remains an **estimate**: January 10 plus 60 inclusive days ends March 9 in a leap year. The tentative history document's March 10/60-day entry is inconsistent; replace the estimate when an authoritative 2028 calendar is published.
- Issue Heat now computes category averages from the viewed session's scored bills, paging all results and reporting failed reads instead of presenting old unscoped aggregates as current.
- Calibration citations remain tied to the three completed calibration biennia; incoming bills do not inflate the training cohort.
- Prefiled bills display “Prefiled — awaiting the start of session” rather than a carryover signal in the detail view and PDF stage line. This is a display correction; stored model outputs and existing AI summaries are not rewritten.
- Calendar exports use actual upcoming meeting/agenda records for the selected session. They preserve supplied locations, do not invent durations, and use exclusive next-day end dates for all-day events.
- Calendar API feeds verify access tokens, query with the user's RLS scope and a public key, restrict personal watchlists to that user with no team ID, return private/no-store responses, and return an error on failed reads. Existing subscription tokens still expire; calendar file exports remain available without a subscription.

## Validation

- **99 automated tests passed**, including new roster completeness, safe committee cleanup, historical chamber changes, calendar authentication/session boundaries, Pacific/DST dates, prefiling, and session-specific aggregates.
- TypeScript check, production Next build, native shell self-test, package boundary checks, and ad-hoc code-signature verification passed.
- Live read-only checks on December 16: **211 current-session records** (dashboard: **204 bills**, excluding other legislation), 37 session-labeled meeting records, zero incoming roster rows in the cloud database. Latest successful sync: **10:56 AM PST**.
- Installed app UI verified: 147 incoming members; Stacy Willoughby's identity/contact, 2026 election, and announced vice-chair assignment; outgoing Steve Conway excluded from current roster and retained in Career view; 32 committees; 18 House; Joint filter; new Business & Economic Development detail and sourced chair/vice-chair roles. Additional final screen checks are recorded below.

## Release boundary and remaining work

The installed personal Mac app uses the reviewed bundled roster and announcements. **These are dated snapshots, not an automatically refreshed full directory.** The imported bill/meeting data continues to refresh online. New official roster changes, complete committee memberships, photos, and biographies require a later source review and app update; the app explicitly identifies partial announcements.

The cloud roster/committee fixes are prepared in this branch but **not published or run against production**. GitHub CLI push authentication is unavailable in this workspace; no service-role database credentials are bundled with the personal app. Connect GitHub to publish the changes, inspect CI, and run/verify the roster and committee workflows. The hosted Vercel site has not been redeployed by this audit.

After publishing: verify 147 incoming roster records, run Bio Sync for available new biographies, inspect committee import status and stable IDs, and verify that historical rows remain intact. Reconcile full assignments after the Senate's January 11 vote and replace the reviewed snapshot once the authoritative directory is current. Do not describe the present partial caucus announcements as final membership.

Authenticated calendar-feed success is covered with controlled tests, not a real user-token subscription. Email delivery, private Team workflows, production write permissions, AI enrichment, and future source publication cannot be certified by the local/read-only audit. Existing AI summaries may still contain stale transition wording and require a separate server-side refresh; their edge-function source is not in this repository.

### Final installed-app checks

The final build was installed in `~/Applications/VectorWA Local.app` and left open on the dashboard. The dashboard now says Pre-filing, shows prefiling Open and 26 days to convening, and no longer offers to switch to the already-selected session. A later December 16 sync (4:39 PM PST) raised the visible current-session bill count to 227, confirming continued live updates.

HB 1001 search and detail navigation worked; the detail correctly displayed Prefiled and Awaiting session. Existing Radar terms and matches loaded without modification. Hearings displayed no upcoming scheduled bill hearings, and exporting that empty selection produced explicit feedback instead of a misleading file. Thirteen public route responses returned HTTP 200; unauthenticated calendar API requests returned 401. The app server log contained no runtime exception during these checks.

### Additional unresolved data findings

Final UI inspection found records titled “Testing Bill” (including session IDs ending 7990, 7992, and 7993) in the cloud bill search. Their provenance and intended retention need investigation before any deletion. No records were deleted by this audit.

The existing HB 1001 AI summary still says carry-over/no advance in its initial session and includes an implausible agency attribution. The structured app status is corrected, but that generated narrative is not verified or regenerated. Some Democratic sponsors also appear beside “Minority Only” labels in existing search results. These are production metadata/summary quality issues that remain open; the audit does not certify the scoring inputs or generated prose as accurate. Review authoritative bill details and repair source metadata/summary generation through the authorized production pipeline before relying on those labels. The frozen scoring function remains untouched.
