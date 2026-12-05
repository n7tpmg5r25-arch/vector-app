# Legislative sync operations

The production data pipeline runs in GitHub Actions. Vercel serves the app;
redeploying Vercel alone does not refresh the legislative database.

## December 2026 incident

GitHub reported `disabled_inactivity` for Nightly Sync, Frequent Pipeline, and
Pipeline Watchdog on December 1, 2026. Their last scheduled runs were on
November 12. The watchdog stopped alongside the jobs it was meant to watch.
On December 2, Bio Sync was also disabled for inactivity.

The December 1 prefiling rollover exposed separate configuration defects:

- The nightly workflow still targeted 2025–2026.
- The frequent workflow targeted the new biennium but the importer derived
  `2026-2027` from `CURRENT_YEAR=2027`, so records would not match the app's
  `2027-2028` session filter.
- The importer requested future yearly inventories instead of the dedicated
  prefiling feed, and its status-history date range started after the current
  date during December prefiling.
- Some upstream and database failures logged errors but exited successfully.

Read-only database verification on December 4 confirmed that the last actual
Legislature import was November 12 at 22:22 UTC. Later `sync_log` entries came
from the `daily-snapshot` safety net, which copies existing scores and makes no
Legislature API requests. Both health checks now filter `notes` by `sync-v2%`;
normal imports, empty prefiling checks, and aborted imports all use that prefix.
A recent snapshot or rescore must not make a stopped importer appear healthy.

Bio Sync had separate startup and rollover defects: its workflow installed only
`app/` dependencies although the script requires the root `dotenv` dependency,
omitted the required `FUNCTION_SECRET`, and selected `2025-2026` directly. It now
installs both dependency sets, passes `FUNCTION_SECRET`, and selects members
through the same session resolver as the legislative sync. The enrichment
endpoint and request format are unchanged.

The Bio workflow reuses the existing `FUNCTION_SECRET` documented in
`docs/SECRETS-INVENTORY.md` and already referenced by the other workflows. Its
value must match the Supabase edge-function secret. Repository documentation
alone does not verify the live secret is still present or matches; a successful
authenticated enrichment call verifies that configuration. The runner does not
need `ANTHROPIC_API_KEY`; that credential stays with the Supabase edge function.

## Shared session configuration

`app/lib/session-calendar.json` supplies the browser and scheduled jobs.
`scripts/pipeline-context.cjs` writes the chosen session and calendar to
`GITHUB_ENV`; the nightly and frequent jobs use the same resolver.

`CURRENT_BIENNIUM` uses the API format (`2027-28`). `SYNC_SESSION` uses the
database format (`2027-2028`). `CURRENT_YEAR` may be either year in that
biennium; it must never be used to derive the database session by subtraction.

The 2027 and 2028 cutoff dates remain the existing estimates. Confirm them
against the Legislature's published calendars before relying on cutoff-based
predictions. Add the next biennium before its prefiling window opens; the sync
fails explicitly when the shared calendar expires.

## Restoring production

1. Run `npm test` from the repository root and `npm run build` from `app/`
   with the normal public Supabase environment variables configured.
2. Review and merge the fixes to the default branch. Confirm Vercel's build
   succeeds; do not re-enable the old importer before the fixes are deployed.
3. In the repository's Actions tab, enable Nightly Sync, Frequent Pipeline,
   Pipeline Watchdog, and Bio Sync if disabled. Existing secrets remain in
   GitHub; no key rotation is required for this incident.
4. Run Frequent Pipeline manually with `force=true` and `sync_only=true`, then
   inspect both the sync and data-quality steps. The data-only option skips
   alert detection and delivery; scheduled runs keep their normal behavior.
5. Run Pipeline Watchdog and confirm it passes for the current session. Verify
   the app's current-session bill list against the Legislature's source.

An empty prefiling feed is valid only when the source request succeeded,
no bills are already stored for that session, and prefiling is still open.
An error, a wrong-session sync, or an unexpectedly empty active session must
fail the checks. Review `sync_log.errors` and the failed Actions step rather
than using `bills_updated=0` alone as an outage signal: unchanged bills are
intentionally skipped during interim.

## Recovery verification — December 4, 2026

[PR #322](https://github.com/n7tpmg5r25-arch/vector-app/pull/322) is merged,
the follow-up snapshot-filter fix is on `main`, and all four sync and watchdog
workflows are active. Vercel's production deployment passed.

At 23:28 UTC, no automatic run had appeared in the seven hours after the
successful manual recovery. The workflow state `active` alone is therefore
not proof that scheduling has recovered. Cron expressions were updated on
`main` to avoid the top-of-hour peak: Frequent at minute 43, Nightly at
08:17 UTC, Watchdog at 16:37 UTC, and Bio Sync at 10:23 UTC on the first of
each month. The existing cadence gate still skips the 08 UTC hour and limits
interim imports to every four hours. Verify a new run with `event=schedule`
before treating automatic dispatch as recovered.

At 04:27 UTC on December 5 (December 4 Pacific time), there were still no
new scheduled runs after the cron update. Manual recovery remains verified;
automatic dispatch remains unresolved. Between 04:33 and 04:35 UTC, all four
workflows were explicitly disabled and re-enabled through the repository-owner
session. GitHub confirmed each enable operation. A new scheduled run is still
required to verify automatic dispatch.

Automatic dispatch was subsequently verified on December 5:
[Frequent Pipeline](https://github.com/n7tpmg5r25-arch/vector-app/actions/runs/47526968514)
was triggered by `schedule` at 13:48 UTC and completed successfully, followed by
[Nightly Sync](https://github.com/n7tpmg5r25-arch/vector-app/actions/runs/47546203656)
at 17:09 UTC, also triggered by `schedule` and successful. These runs prove
automatic dispatch has resumed; their delayed start times do not establish
that GitHub has returned to the requested cadence.

- [Frequent Pipeline](https://github.com/n7tpmg5r25-arch/vector-app/actions/runs/47375983081)
  passed with `force=true` and `sync_only=true`. It selected `2027-2028`,
  successfully queried the official prefiling feed (zero bill versions), and
  upserted 37 committee meetings and 117 agenda items. The data-quality check
  passed. Alert detection and delivery were skipped for this verification.
- [Pipeline Watchdog](https://github.com/n7tpmg5r25-arch/vector-app/actions/runs/47376500025)
  passed after that import, using the corrected importer-only freshness query.
- [Bio Sync](https://github.com/n7tpmg5r25-arch/vector-app/actions/runs/47376160515)
  passed. GitHub could not serve the enrichment step's log during review, so
  this result alone does not verify an authenticated enrichment request.
- All 61 regression tests and the production Next.js build passed, including
  eight hearings-source regression cases. Workflow
  YAML and embedded shell commands were checked. Bill scoring is unchanged.

## Monitoring limitation

Keep GitHub failed-workflow notifications enabled. A watchdog scheduled inside
the same inactive repository cannot detect its own suspension. An independent
monitor or scheduler is needed to detect another repository-wide scheduling
shutdown; this fix does not create an external monitor or grant new access.

## Hearings source and remaining cleanup

The legacy `hearings` table returns `PGRST205` (missing table) in production.
The Scheduled Hearings section now reads `committee_meetings` and its
`meeting_agenda_items`/`bills` relationships, scoped to the selected session and
upcoming Washington dates. Unlinked work-session items do not create bill
hearings; repeated bill entries are deduplicated within each meeting. Query
failures show a retry card rather than an empty calendar. Date-only values
retain their calendar day when displayed in Pacific time.

Cancellation cleanup still needs database foreign-key verification before
removing stored meeting records. This limitation should not be mistaken for
a failed bill sync.
