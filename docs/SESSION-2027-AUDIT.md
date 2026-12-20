# 2027–2028 transition audit

Roster reviewed December 16, 2026; live source and display follow-up December 20, 2026, America/Los_Angeles. This audit touches Public, Registered, and Team display surfaces; existing authorization and RLS boundaries are retained. The frozen `scoreBill()` implementation is unchanged.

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

- **120 automated tests passed**, including new roster completeness, safe committee cleanup, historical chamber changes, calendar authentication/session boundaries, Pacific/DST dates, prefiling, and session-specific aggregates.
- TypeScript check, production Next build, native shell self-test, package boundary checks, and ad-hoc code-signature verification passed.
- Live read-only checks on December 16: **211 current-session records** (dashboard: **204 bills**, excluding other legislation), 37 session-labeled meeting records, zero incoming roster rows in the cloud database. Latest successful sync: **10:56 AM PST**.
- Installed app UI verified: 147 incoming members; Stacy Willoughby's identity/contact, 2026 election, and announced vice-chair assignment; outgoing Steve Conway excluded from current roster and retained in Career view; 32 committees; 18 House; Joint filter; new Business & Economic Development detail and sourced chair/vice-chair roles. Additional final screen checks are recorded below.

## Release boundary and remaining work

The installed personal Mac app uses the reviewed bundled roster and announcements. **These are dated snapshots, not an automatically refreshed full directory.** The imported bill/meeting data continues to refresh online. New official roster changes, complete committee memberships, photos, and biographies require a later source review and app update; the app explicitly identifies partial announcements.

The repair branch was published through authenticated GitHub Desktop. [Draft PR #324](https://github.com/n7tpmg5r25-arch/vector-app/pull/324) contains the changes. [Bio Sync run #10](https://github.com/n7tpmg5r25-arch/vector-app/actions/runs/50570474809) succeeded on December 19 at 6:29 PM Pacific from commit be48ebd: 147 incoming profiles and 165 announced committee seats were imported, replacing 459 superseded committee rows within 2027–2028. A December 20 public read confirms all 147 identities match, all 165 seats have stable IDs and match their announcements, and 456 historical roster records remain. No service-role credentials are bundled with the app. GitHub also reports a successful Vercel preview; the production site has not yet been updated by merging this branch.

Before relying on recurring directory refreshes, merge the workflow fixes; the old main-branch committee job can otherwise repopulate outgoing assignments. Run Bio Sync with enrichment selected for available new biographies. Reconcile full assignments after the Senate's January 11 vote and replace the reviewed snapshot once the authoritative directory is current. Do not describe the present partial caucus announcements as final membership.

Authenticated calendar-feed success is covered with controlled tests, not a real user-token subscription. Email delivery, private Team workflows, production write permissions, AI enrichment, and future source publication cannot be certified by the local/read-only audit. Existing AI summaries may still contain stale transition wording and require a separate server-side refresh; their edge-function source is not in this repository.

### Final installed-app checks

The final build was installed in `~/Applications/VectorWA Local.app` and left open on the dashboard. The dashboard now says Pre-filing, shows prefiling Open and 26 days to convening, and no longer offers to switch to the already-selected session. A later December 16 sync (4:39 PM PST) raised the visible current-session bill count to 227, confirming continued live updates.

HB 1001 search and detail navigation worked; the detail correctly displayed Prefiled and Awaiting session. Existing Radar terms and matches loaded without modification. Hearings displayed no upcoming scheduled bill hearings, and exporting that empty selection produced explicit feedback instead of a misleading file. Thirteen public route responses returned HTTP 200; unauthenticated calendar API requests returned 401. The app server log contained no runtime exception during these checks.

### December 19 bill data-quality follow-up

The current official sponsor feed still reconciles to the reviewed 147 members with no identity, chamber, party, or district differences. The committee importer still reports announced memberships (165 identified legislators). The cloud contains 270 current-session records, including 262 bills. The latest sync read was December 19 at 9:57 AM Pacific.

Seven stored records—HB 3050, 3051, 3052 and SB 7990, 7991, 7992, 7993—have exact “Testing Bill N” titles in their cached prefiling source. On December 18 they were absent from the official prefiling feed and individual detail lookups. No database records were deleted. Lists and counts now omit those IDs only while the stored title remains one of the known placeholders; a substantive replacement under the same ID is allowed. Hydrated watchlists, Radar matches, hearing agendas, and Team briefings also suppress placeholder rows. The importer skips exact placeholder titles before scoring or writing. Genuine legislation about testing remains visible, including SB 5123. Live filtered counts are **255 bills**, and searching “Testing Bill” returns zero rows.

The “Minority Only” problem was a Search display condition, not inconsistent sponsor-party data. It previously treated every non-bipartisan bill as minority-sponsored. Search now requires an explicit false majority-sponsor flag and a known party before showing the label.

The official committee directory and membership endpoints do not supply chair roles. The sync now uses reviewed, sourced, session-specific chair announcements, scopes names by chamber, and clears unavailable display metadata. Partial announcements cannot overwrite a complete roster through the legacy roster writer. This metadata is applied after scoring; the frozen `scoreBill()` function remains byte-identical.

HB 1001's stored AI summary incorrectly describes committee/carryover status while its source record says H Prefiled. A conservative display guard hides clear contradictory status narratives in bill pages, search snippets, metadata, and PDF briefs, with an explanation on detail/brief surfaces. Analyst-edited summaries are preserved. It does not validate or regenerate the remaining policy prose, and stored AI summaries remain unchanged. Negative and hypothetical statements and substantive carryover provisions (such as tax credits) are covered by regression tests.

Server-side aggregate views and automated notifications can still reflect stored placeholder records until a separately reviewed database/pipeline cleanup is deployed. Private Team authorization, email delivery, and hosted production behavior remain outside the completed local checks; the directory workflow writes are verified above. The UI filter does not delete saved references or modify scores.

The December 19 package passed the production build, type check, native self-test, and code-signature verification and was installed over the prior personal app while preserving app data. UI checks confirmed 255 real bills, today's sync timestamp, zero “Testing Bill” search results, the HB 1001 summary notice, an incoming Stacy Willoughby record, and the 32-committee directory. The app was returned to its dashboard.

Bio Sync now supports a manual directory-only run (the default). It verifies regression tests, refreshes members and committee seats under the shared sync concurrency group, and only runs biography enrichment when requested or on its monthly schedule. This lets directory writes be verified without sending alert emails or invoking bill-summary generation.

### December 20 display follow-up

The footer previously fetched once and kept a preformatted “today” label indefinitely. It now rechecks the current session's actual importer on navigation, foreground resume, and every five visible minutes, and reformats the calendar-day wording every minute. A recent score snapshot or historical import cannot imply current legislative freshness; read failures and importer errors are explicit. Legislative action/hearing dates preserve their source calendar day, correcting HB 1001's December 7 action appearing as December 6 in Pacific time. These display changes do not rewrite source records or scoring inputs.
