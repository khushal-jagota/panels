# Deployment

A release is built and checked once as sealed packages for Linux and Apple Silicon, and those same bytes are installed. A push to `main` publishes. Installation happens only when the owner presses **Update**. The host never builds code.

## Publication

A release pull request into `main` builds and checks the packages. The [check list](../scripts/release-prep/README.md#choose-checks-for-the-release-pull-request) starts with suggestions from the files changed since the last release. Review and correct them before opening the pull request. The final selection is explicit even when no extra checks apply. A change to installs, updates, packages or stored data selects the installed upgrade on each affected platform. A failed or skipped selection blocks publication.

```text
staging PR → selected checks
staging push → server, web and browser suites + production startup
PR into main → staging upgrade report + native builds and startup checks + selected checks
merged main → match the checked record → sign and check Mac package → publish
```

During a burst of staging merges, each workflow finishes its active run and keeps only the last push to enter its queue. The desktop build also checks for an existing build of the latest staging commit. Pull requests and releases run separately.

A retry keeps the successful jobs in the same run. Each package check records the IDs and SHA-256 hashes of the ZIPs it read. The final receipt matches them to successful builds and records the attempt for each job. A replacement package needs fresh results from its consumers. The [retry procedure](../scripts/release-prep/README.md#retry-an-interrupted-release-check) keeps the two platforms independent.

After publication, The Boss can [check the public joined Mac update](../ops/mac-executor/public-update-proof.md) on a disposable Mac before the User updates. This manual check uses the published signatures.

The daily upgrade test reads [pinned release history](../server/environments/updates/installer/testing/release_history.txt). A new release cannot change that input for open pull requests. Staging pushes and scheduled server checks include the latest releases. Before publication, a separate job tests staging with the proposed release added. Its report does not affect qualification.

Before merge, [release prep](../scripts/release-prep/README.md#check-the-selected-release) compares the selected tree with the pull request and test merge. The same receipt check runs before approval, immediately before merge and on main. The publisher verifies the uploaded package and evidence hashes while the release is still a draft.

The publication records the [minimum iPhone build](ios-compatibility.md). GitHub Releases keeps the archives, manifest and evidence permanently. The desktop release stays GitHub's latest release. Machine compatibility checks use [retained baseline archives](../ops/machine-release-baselines.md).

## Daily checks

On a staging push, the server and web jobs check types and run their suites. The browser job checks the selection rules and test inventory before it runs Chromium. A newer push can replace a queued run. Release qualification has separate triggers and ignores close events.

`staff wait-for-checks` stops at merge. To get the staging result in the merging Worker, set `PR` to the pull request number and run this from the checkout after merge.

```sh
sha=$(gh pr view "$PR" --json mergeCommit --jq '.mergeCommit.oid')
test "${#sha}" = 40 && staff watch save staging-checks --every 3 --file - <<EOF_WATCH
export default async ({ read, wake, finish }) => {
  const { workflow_runs } = await read('github', 'list_workflow_runs', {
    owner: 'regularstaff', repo: 'regular-staff', branch: 'staging',
    event: 'push', headSha: '$sha'
  });
  const run = workflow_runs.find(r => r.path === '.github/workflows/typescript-backend.yml');
  if (run && run.status !== 'completed') return;
  await wake('Staging $sha: ' + (run ? run.conclusion + ' ' + run.html_url : 'missing run'));
  finish();
};
EOF_WATCH
```

Run `staff watch test staging-checks`. If the test shows a result, act on it now. Otherwise, after a successful test, run `staff watch on staging-checks` and end the turn. Keep the Worker open until the result arrives. Delete the watch with `staff watch delete staging-checks`. Investigate failures and tell the supervisor if staging broke. Report a canceled or missing run as unverified. Record repair time separately from the wait before merge.

Nightly checks run the server on both supported test runtimes, the web and browser suites, and the native Linux and Mac checks. GitHub reads schedules from the default branch. The native jobs use one staging commit. A successful scheduled run for the same staging and main commits covers both platforms until its record expires in 30 days. Manual checks always run.

## The first install before a merge

[First install check](../.github/workflows/first-install-check.yml) does the complete first install on a clean Mac and a clean Linux computer, for each pull request into staging that changes the files in its list. Changes to `*.test.ts` and `*_test.py` files alone skip both installs unless the staging install runs those tests. Keep the explicit test list in sync with the staging steps in [the install workflow](../.github/workflows/typescript-first-install.yml). If no file needs an install, the required check passes after selection. The result is the check `first install (Linux and Mac)`.

These checks use up to three of the five Macs, leaving two for releases and iPhone builds. Consecutive pull request numbers cycle through three queues. Each queue runs one Mac check at a time, including retries. If a job waits for a Mac, the other two queues can continue. A check cannot move to an idle queue.

Each queue holds up to 100 waiting jobs. If it fills, GitHub cancels new arrivals and keeps the waiting jobs. A new push stops the old run of the same pull request. While a pull request waits, its result is not there yet. GitHub cancels a job that gets no Mac in about 15 minutes. The check then asks again, three times in all, and after that the result turns red. Choose **Re-run failed jobs**, or run `gh run rerun RUN_ID --failed`.

Both systems join a second machine. The separate Mac recovery and command input test runs on manual installs.

The Linux install uses the time zone Asia/Kolkata without its old name, as Debian 13 has it.

## What a release is

The archives and a manifest hold the server, the built screens, the Node runtime and the machine code for each system. Installation runs no package installer and no source build. They also hold the programs of [the memory](memory.md#how-a-release-gets-the-programs).

All four packages (the home and the machine code, for Linux and the Mac) get their files from one step, `export_app` in `server/environments/release/build.ts`. It exports the whole commit, removes the iPhone app and the tests (`unused_in_packages`), installs the server dependencies and builds the web app. After that, each system only adds its own native files, start files and signed launcher. No list of folders decides what a Mac gets.

The build of the home and of the Linux machine code also bundles the `staff` command into one file, `server/cli/bundled_command.mjs`, so that a short command starts fast. `bin/panels` starts it only if its digest matches. If the file is missing, damaged or from another build, the command runs from its source. `serve`, `restart`, `stalls`, `environment` and `executor` always run from the source.

The files of a release have old names, such as `panels-app.tar.gz`, until each installed copy knows the later ones. The readers accept both names of a file, of the package format and of the publication (`publication.json`, later `release.json`). A copy that knows only `publication.json` does not see a release with `release.json`, so it takes the newest one before it. Each package has the launcher as `bin/regular-staff-launcher` and as `bin/panels-launcher`.

Each package has both `bin/panels` and `bin/staff`. The latter runs its neighbor and asks for help under the name `staff`. A machine puts its runtime commands before account tools and reports `staff_command` on its lease only after it finds the executable pair. A joined Mac also has both commands in its manual console folder.

A home adds `~/.local/bin/staff` only when it owns the shared `staff` command. Both run the selected app through `app/bin/panels`. If the installer restores an older app, both names still work and the old app shows its original help. A later update can reuse the same files. Setup and updates leave a different `staff` command alone.

The host supplies the system libraries in the release's runtime contract, media tools such as `ffprobe`, and credentials. Credentials, data and logs stay outside the release, so replacing the app does not replace them. A home without `ffprobe` still takes pictures and videos, without their size, and the message box says how to install it. Conversations use owner-maintained agent CLIs that an app update does not change ([Conversations](conversations.md)).

The release holds no agent. An older release carried Claude Code and Codex, and [the update keeps those copies](conversations.md#agents-from-an-older-release).

### Which release is trusted

Four parts choose a release: the installer script, the updater, the server move and the setup in the Mac app. They follow the same rules:

- The updater asks GitHub for releases by repository number `1308911820`. The release link gives the current name. Only on this numbered list can a publication also name `regularstaff/regular-staff` or `khushal-jagota/panels` after a move. Service files retain that spelling so an older home still reads the numbered list after rollback. Homes also recognize `khushal-jagota/headroom` in service files only. The source and publishing records must agree on the name at publication. Its `publication.json` proves a push to `main` that `publish-typescript-release.yml` built, and names each package file on the release. The updater, the move, the script and the Mac app find that repository by its permanent GitHub ID.
- The newest publication date on any page wins, if that release has a package for this system. Otherwise the next one is checked. The server move and `--revision` ask for one exact revision.
- A release on the way that fails a check stops the choice, so nothing installs. The server then says why in its update status.
- Each redirect stays on HTTPS, and a saved GitHub token goes only to GitHub's API.
- A home package has at most 4 GiB packed and 8 GiB unpacked. Machine code has at most 2 GiB packed and 4 GiB unpacked.

The updater and the move share `server/environments/release/published_releases.ts`. The script and the Mac app cannot import it. `server/environments/release/testing/published_releases.json` holds fictional releases and fixed files with the expected answers, and the tests of each part read it. A rule change therefore starts with a case there.

A new home or joined computer uses the current folder and service names in [the installation names](../server/installation/names.ts). The app, installer and server also recognize future names. They check both locations before a new installation or move. Updates and recovery use the selected installation. A folder name alone never authorizes removal.

**A first install needs no release list.** GitHub gives its list only some times in an hour to one internet address, and an office or a data center shares one address. The installer script, a machine join and the setup in the Mac app therefore first read a file at a fixed address. The permanent GitHub release `installation-files` holds a copy of each release's `publication.json` under its commit, and the newest one as `newest.json`. A join asks for the commit of its home. The others ask for the newest.

- For both the file and the ZIP, GitHub must redirect to its release asset host with repository number `1308911820` in the path. GitHub does not guarantee this format. If the format is unknown, the installer discards the response and asks for the list by number. If the number differs, the installer stops. The package comes from the address that contains the release's tag and the file name, so GitHub can give only that file of that release. Its hash must match.
- An install does not see which commit the tag points to. The publisher checks that, and only then writes the files.
- If GitHub gives no file or no package, or if the release has no package for the system, the install uses the list with all its checks. Releases from before these files take this way.
- If the file or the package fails a check, the install stops. It never goes on to the list.
- "Newest" follows the order of the builds on `main`, so a second run of an older build does not go back.
- Keep control of `regularstaff/regular-staff`. The install command and setup scripts use that address before the release checks run.

The updater and the server move use only the list. `installation-files` is a pre-release and never the latest release, and every reader of the list skips it. The [release guide](../scripts/release-prep/README.md#withdraw-a-release) says how to withdraw a release.

A home from before the rename of the repository has the old name in its service file. The server reads that name as the new one and leaves the file as it is. A release from before 13 December 2026 names the old repository, so it cannot be installed again. A failed update does not install a release: it puts the kept version back.

## How an install happens

**Getting ready.** When clients read update status, the server checks GitHub at most once every 15 minutes without a token, or once a minute with one. If GitHub does not answer or says to come later, for example at its hourly limit, the home keeps its last result and an offer that it already found. It says that it cannot check only after three hours of such failures. The time starts at the first one, and a restart starts it again. A refusal that will not pass, such as a wrong token, and a release that fails a check show at once. It takes the newest [trusted release](#which-release-is-trusted) that has a package for its system. It does not need the original Actions artifacts or run records. For a release it is not running, it streams the archive to disk, checks its fingerprint against the receipt once, and unpacks it beside the live app on the same disk. It checks that the unpacked release names itself as the receipt does and that the host meets the release's runtime contract, and keeps the matching Mac runtime. A release accepts a database at its own schema revision or at an earlier revision on its own step chain (the Python baseline's last revision, or an earlier TypeScript schema step). An older revision, or an unknown, ahead, or divergent one, is refused, and a backup does not change that. Only then does the card show **Update available**. After a failed release check, the screen shows that it could not check for updates. Discovery retries on its next pass. Only one waiting release is kept. A press on Update during a check keeps the files of that release.

**The press.** While the home prepares the rollback copy, it keeps accepting messages and the sidebar shows “Updating…”. The home then stops new sends and gives pending sends up to 30 seconds to finish. The home hands over to an independent installer, a separate systemd unit on Linux or a LaunchAgent on a Mac. It runs from the previous release. While the home waits for it, the page says "Starting the update", and messages are refused. The home waits at most 60 seconds after its start command. If the operating system says that the job ended or is not loaded, the home gives up within seconds. An installer that comes after that changes nothing. The installer starts the new release, waits for it to be healthy and for the home's own machine to connect, and then reopens writes.

**Database changes.** The home can make an online copy when it offers a release. It releases that reader while the offer waits so the WAL can be recycled. At the press it holds a read transaction and refreshes a stale copy while still serving. The installer opens its own reader before stopping the service and keeps the connection open through capture. This preserves the WAL across the last server close.

The installer checkpoints the stopped database and lets SQLite apply the WAL to the staged copy. It compares committed frame counts and copies page one because online backup changes the header. It can reuse the same database file if the WAL generation still matches or the main file is unchanged. After a complete checkpoint SQLite can start a fresh log even with a reader. If the main file changed, the home refreshes the copy before shutdown when the log has restarted or is fully checkpointed. Under the write lock the installer checks that the database identity and log generation still match those from before its checkpoint. A gap during the stop discards the temporary copy and restarts the previous release. Press Update again to retry. The [rollback copy](backups.md#the-update-snapshot) reaches disk before the new release runs its schema steps. Each step retains its own foreign key and integrity checks.

The previous release makes and restores the copy. The first update into a release with this change still uses the older snapshot procedure. Both formats work for interrupted recovery in the new release. The faster procedure starts with the next update that needs a snapshot.

**Service files.** One description in the code says how the operating system starts and stops the home. While the home is stopped, the new release writes its own version over the installed files. It keeps the environment of each file, which holds the ports, paths and keys of that home. It does not touch systemd drop-in files. The old files are saved first, and they come back if the new home does not start. A machine update does the same for the service of its machine. The previous release runs the installer, so a change to this process works from the update after it.

The home can restart while agents work on their computers. Each [machine](executor.md#updates-and-health) then updates on its own. The confirmation shows how many agents a restart interrupts. It omits the line when the count is zero. Regular Staff resumes interrupted turns after the restart. [Conversations](conversations.md) describes how each type of work recovers.

A busy computer can restart without a gap between turns. A program write can delay the restart for up to ten minutes. At the limit, the computer stays on its current code and reports a failure. The write can finish. The User can then retry that computer.

The [desktop app](desktop.md#app-updates) keeps its own update sequence.

The same press covers [installed agent programs](conversations.md#update-a-backend) on the home and every registered computer. The home must pass its health check and accept writes first. Each computer starts as soon as its machine code is current. A computer that needs no new machine code still checks its programs. An offline computer catches up when it reconnects.

A failed program leaves the home and the other updates intact. The sidebar shows one card, only if a program did not update. The card opens Settings → Backends for that computer, where the agent shows the reason. A waiting update shows there too. On iPhone, open Updates. **Try again** retries just that item. The agents in the clouds of their makers have nothing to update on a computer, so no list names them. If only the model list failed, Regular Staff reads it again without another program update.

A first install on a Mac home follows the [Mac procedure](../ops/mac-home/installation.md).

## What can be undone

- **Before the stop.** A refusal or a failed snapshot leaves the running app unchanged. The home also checks the free space at the press, and the installer checks it again before the stop. An update that changes the database needs free space of about twice the size of the database: once for its copy and once for the way back, which keeps the original. For a database of 8 GB that is about 17 GB, with the log and the managed files. If the room is too small, the update says how much is missing and changes nothing. The check cannot know how much the new release's own steps add to the database.
- **During the trial.** A failed release is rolled back to the previous one. On a Mac, launchd can restart the failed release again and again. The return then looks for its current process until it can stop it, for up to two minutes. An update that changes the database takes a [snapshot](backups.md) first and restores it. Its checks cover the changed tables, so damage elsewhere can go unseen until the next full backup.
- **After success.** The database is never restored automatically. A previous app refuses a database at a different revision. If the only step added tool result compression, use the [reversal below](#return-to-the-format-before-tool-result-compression) to keep later work. For other steps, restore that update's backup while the service is stopped. **Data written after the step is lost.**

If the installer is interrupted before acceptance, its service manager can restart it to reconcile the saved attempt under the lock. It puts back any required snapshot and the previous service files, and then the previous selection. If the home starts first, the app makes the same decision and the same return. The running server cannot replace its open database, so it asks for a restart. If the record, the marker and the selected release do not agree, writes stay closed for a manual repair. Do not delete the update marker (`data/update-barrier.json`) by hand. Without it, the home refuses to start while its update has no result. After acceptance it preserves the newly committed data. Diagnose failed rollback from the installer journal and retain both releases and the snapshot.

If rollback fails, writes stay closed. Diagnose it from the installer journal, and keep both releases and the snapshot.

The archive digest detects damage after a write. If something wrote into the installed tree, leave it in place and report it. Never clean the installed tree to force an install through.

## The desktop app

The macOS desktop app has its own workflow, separate from the home's publication. On a push to `main` that changes the app, its screens or the server, or on a manual run, a GitHub-hosted Mac builds it, signs it with the Developer ID of the Blue Door Labs team and the hardened runtime, and sends it to Apple for notarization. Then it staples Apple's ticket to the app and checks the result with Apple's own tools, so that a Mac opens the download with no warning. For each branch, one run works at a time and only the newest one waits, so a newer push replaces a run that has not started. The signing certificate and the notarization key are repository secrets, set once ([steps](../ops/desktop/signing.md)). The run keeps the signed zip as the `regular-staff-mac` artifact for 30 days. The CI run number sets its version, `0.0.<run>`.

`desktop-staging.yml` calls the same build for staging: once each night, and on a push to staging that changes `desktop/` or one of the three desktop workflow files. It builds the newest staging commit, or nothing if that commit already has a good build. GitHub reads the nightly schedule from `main`. The Linux checks of the app run in the same build, and on each pull request that touches the app, its screens or the server. The publication on `main` builds and checks its own app and never uses a staging build. If a night fails, GitHub emails only the account that last edited the schedule, and the next night tries again.

## The private route

Publication never changes Tailscale Serve. If the private route is lost, run the manual workflow `.github/workflows/recover-private-route.yml`.

## Code

- `.github/workflows/publish-typescript-release.yml`: publication. `desktop.yml`: the desktop app, with its Apple secrets in [signing](../ops/desktop/signing.md). `desktop-staging.yml`: its nightly staging build.
- `server/environments/release/`: building, sealing and admission.
- `server/environments/updates/`: discovery, the press, the attempt record and the card ([update API](../server/environments/updates/README.md)). Its `installer/`, `machine/` and `darwin/` folders hold the installer, external machine updates and Mac home updates.
- `web/src/lib/updates/`, `ios/RegularStaff/Features/More/Updates/`, `desktop/server_update_page/`: the clients.
- `server/installation/service_definition.ts`: every service of a home and of a joined machine, and the list of their files.
- `ops/panels-environments/`: the other user units of the VPS.
- `scripts/dev`: the npm launcher for development. Development state stays separate from the installed app.

### Mac Messages helper

Regular Staff Messages Helper stands beside the Mac launcher in `launcher/` of the machine package, with its own bundle identifier and the entitlements for Automation and Contacts. It has its own place, so macOS can ask for its permissions. The Mac build signs both apps. Promotion verifies the helper and signs it with the same team as the launcher, and sends both to Apple for notarization. The comparison reads both programs and requires equal bytes before the signature, except the sizes that signing changes. It also compares the entitlements, and the resources byte for byte. The `mac-signature` release check runs the same promotion with a certificate that the job makes and deletes. The clean Mac check uses ad hoc signatures only. It checks initial access without granting any permissions.

The program that starts a new Mac home comes from an earlier release and has no Messages helper beside it. So a release also holds the signed helper alone, as `messages-helper.tar.gz`, and `publication.json` names it under `messages_helper`. Installed versions skip this file. The home downloads it from its own release when the person opens the iMessage setup for that Mac, and checks the digest. The Mac checks the signature for our team and the identifier of the helper before the helper gets its place. The next update brings a machine package with its own helper.

## Return to the format before tool result compression

If the stopped database is at `ts_20270303_tool_results` and the previous app expects its immediate predecessor, run this command from the release that added compression. The service must stay stopped until the previous app starts. Allow disk space for the expanded results.

```sh
node server/core/database/tools/expand_tool_results.ts "$DATABASE"
```

The command takes exclusive access, checks the schema and expands results in transactions. It verifies the original bytes, checks for missing results and checks database integrity before it restores the prior schema. It keeps results written after the update. If interrupted, run the same command again. If a check fails, keep the previous app stopped. Automatic recovery from a failed trial still uses the installer snapshot.
