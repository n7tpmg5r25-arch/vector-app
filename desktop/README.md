# VectorWA Local for one Mac

This personal application runs VectorWA in its own Mac window. It includes
the web app and its Node.js server, so opening it does not depend on Vercel.
The existing mobile column is retained; no desktop page redesign is applied.

It still needs internet access for legislative data, Supabase sign-in,
account watchlists, Radar, and other online services. The existing GitHub
Actions jobs continue updating the same database even while the Mac app is
closed. The application does not create another database or sync schedule.

The package supports the existing Public and Registered experiences, and
retains Team routes for an already authorized account. Supabase permissions
and normal sign-in still apply. Reading public data and saving a device-local
watchlist do not require a service key. To access an existing account, use the
sign-in screen and enter the email code in the app; the Mac app has a separate
sign-in session from the website.

## Build

Use macOS 13 or later, Xcode command-line tools, Node.js 22 or later, and the
repository's installed dependencies. Builds target the architecture of the
Node.js executable used to run the script.

Create a JSON file outside the repository with exactly these public settings:

```json
{
  "NEXT_PUBLIC_SUPABASE_URL": "https://YOUR-PROJECT.supabase.co",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY": "YOUR-PUBLIC-PUBLISHABLE-OR-ANON-KEY",
  "NEXT_PUBLIC_ENABLE_PUBLIC_LAYER": "true"
}
```

Keep the `LICENSE` from the official distribution of the Node.js version used
for the build. The script can find it next to a normal Node installation; use
`--node-license` when that file is stored elsewhere. Its upstream location is
`https://github.com/nodejs/node/blob/vYOUR-NODE-VERSION/LICENSE`.

```sh
node scripts/build-mac-app.mjs \
  --config "/path/to/public-config.json" \
  --node-license "/path/to/Node-LICENSE"
```

The result is `dist/VectorWA Local.app`. Copy it to your user's Applications
folder and open it. The package contains its own Node executable, public
assets, fonts, and server dependencies; the repository does not need to remain
at its original location after installation.

The builder refuses `.env*` files in `app/`, strips inherited credentials from
its build environment, and rejects service-role or secret keys in the JSON.
Move local environment files outside `app/` temporarily when building. Neither
`SUPABASE_SERVICE_KEY` nor `FUNCTION_SECRET` belongs in a distributable package.
Bundled code and settings can be read by anyone with access to the application.

The application is signed locally for use on this Mac. It is not a notarized
release for distribution to other people. A new package must be built for
another processor architecture.

## Updates and local data

After source changes, run the build command again and replace the installed
application after quitting it. This updates local code only. It does not
publish a website or change GitHub or Vercel settings. There is no automatic
application updater.

For changes only to the native Mac wrapper, add `--skip-build`. The script will
reuse the Next.js build only when the recorded source, public configuration,
Node.js version, processor architecture, and build ID still match.

The native shell keeps a writable server copy under
`~/Library/Application Support/VectorWA Local/runtime/`. Sign-in and browser
storage belong to the app's persistent WebKit data store. Replacing the app
bundle does not intentionally clear that data. Database-backed watchlists
remain in Supabase; device-local watchlists belong to this app's local storage.

## Features needing separate server credentials

The personal package deliberately has no privileged server keys. Existing
admin actions, test-email sending, and server-backed calendar feeds that use
those keys are not configured in this package. Ordinary sign-in, browsing,
account watchlists, and client-side exports use the normal public client and
the signed-in user's permissions. Email delivery and scheduled imports that
already run in Supabase or GitHub continue independently.

In the Mac app, Hearings and Watchlist export calendar files instead of
subscribing to a server feed. These files contain the currently displayed
upcoming hearings and their published times and locations. Import them into
Calendar if desired; they are snapshots, so export again after schedule
changes. An empty schedule shows a message instead of downloading an empty
calendar. PDF and calendar downloads use the Mac's Save dialog.

The app's server listens only on `127.0.0.1:43178` and stops when the app quits.
If that port is occupied, close the previous VectorWA Local instance or the
other program using it, then reopen the app. Do not expose this local server
to the network.
