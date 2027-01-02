# Release prep scripts

## Choose checks for the release pull request

Compare the last published source commit with the exact candidate. The command includes both ends of a rename.

```sh
python3 server/environments/release/testing/release_risks.py LAST_RELEASE PIN
```

The draft gives one `Release checks:` line and four questions. It names the first changed file behind each suggestion. Read the changes, correct the line and reasons, then paste them into the description of the pull request to `main`. A path can miss a change in behavior or suggest a check for an unrelated edit.

- For an install, update, package or stored data change, keep `linux-upgrade` or `mac-upgrade` for each affected system.
- For fresh setup and a second machine, use `first-install`. Use `mac-join` for a clean Apple Silicon join or launcher transition and `mac-signature` for a change to the Mac runtime package or signing.
- For older machine messages, recovery or the minimum version, use `machine-compatibility` on both systems.
- For changed shared inputs or missing proof on the candidate, include the affected `server-suite` or `web-suite`. If an existing pass covers the same inputs, remove the repeat.

If no extra check applies, use `Release checks: none`.
A missing, repeated or unknown choice blocks qualification. An edit to the description starts a new run.
For a manual rehearsal, enter the same list or `none` in the workflow input.

## Put in the page of the release

The check stops a release pull request that brings no new page and does not say why. [What has changed](../../docs/what-has-changed.md) tells where the page goes. Try it before you open the pull request:

```sh
python3 server/environments/release/testing/check_release_page.py origin/main
```

## Retry an interrupted release check

For a confirmed runner or checkout interruption on the current release pull request, use **Re-run failed jobs** in the original run. For a single interrupted job, use `gh run rerun RUN_ID --job JOB_ID` with its numeric job ID. GitHub keeps successful outputs and runs dependents again. Check the original cause before a retry. Investigate test failures.

If a package has expired, retry its build so every dependent check gets the new package. A different head, merge tree or check selection needs fresh qualification. Never retry publication to fix first-install files.

## Check upgrades on staging

**Check staging upgrades** tests staging once with the candidate added to the released database formats and does not block publication. If it fails, record the failure in the release verdict and start a repair on staging before refreshing the history.

After publication, refresh the pinned history for pull requests in a separate change to staging. Staging pushes and scheduled checks already read the latest history.

```sh
git fetch origin main
git rev-parse origin/main > server/environments/updates/installer/testing/release_history.txt
```

## Check the selected release

From a checkout with the selected commit, use the same receipt check as the publisher.
Each command reads GitHub without changing it. Stop if it fails.

1. When GitHub has prepared the test merge, save the candidate. Use the pull request number and the full SHA selected for release.
2. After qualification succeeds, keep the resulting receipt with the review. It includes the head, test merge, checks, run, attempt and exact packages.
3. After approval, use the approved file. The last command prints the head for `--match-head-commit` only if the approved receipt still matches. Wait for all required checks before merging.

```sh
check=server/environments/release/testing/check_promotion.py
python3 "$check" pin NUMBER FULL_SHA > candidate.json
python3 "$check" ready candidate.json > review.json
python3 "$check" verify review.json
```

On main the publisher matches the merged tree, checks each ZIP against its own record and verifies the uploaded hashes before making the release public. No extra download is needed for routine releases.

## Withdraw a release

A first install reads `newest.json`, or the file of one commit, from the permanent release `installation-files`. It does not see a pre-release mark on the release itself. Withdraw a release in this order:

1. Read `newest.json`. If its `source_run.source_sha` is the commit of the bad release, delete the file: `gh release delete-asset installation-files newest.json`.
2. Delete the file of that commit: `gh release delete-asset installation-files <commit>.json`.
3. Delete the bad release and its tag: `gh release delete <tag> --cleanup-tag`. A second run of one build makes a second release, so do this for each `server-<commit>-*` release.

First installs then use the release list, which gives the newest good release. The next release writes `newest.json` again. Do not run the job `installation-files` of the withdrawn release again. Never delete `installation-files` itself, never remove its pre-release mark, and never make it the latest release.

If that job fails, the release is public and stands. First installs can still get the release before it. Run the failed job again.

## Rehearsal scripts

These scripts rehearse a release on a private copy of live. The Ticket that prepares a release uses them. Several hold paths and names from the VPS or from one rehearsal, so read a script before you run it.

The method: copy live read-only (`copy_and_sanitize.py`), admit the hosted build (`unpack_and_admit.ts`), launch the copy on a private port (`launch_copy.sh`), time the schema steps and snapshot flow, check readiness and owner sends, load the largest conversations in a browser (`browser_check.mjs`), compare live before and after (`live_snapshot.py`, `compare_live.py`), stop by exact PID (`stop_copy.py`), and write the report. `make_report.py` is specific to one old rehearsal.

Set `CANDIDATE_SHA` (`readiness.py`, `snapshot_flow.py`, `update_from_live.py`), `LIVE_SHA` (`live_snapshot.py`, `update_from_live.py`, `copy_machine.sh`) and optionally `UNIT_PREFIX` (`launch_copy.sh`) to full SHAs and a private worker unit prefix. The scripts refuse the live port 8767.

## Keep the copy safe

Create a mode-0700 .release-checks folder in the checkout. In a private Linux network namespace run `python3 -I scripts/release-prep/copy_and_sanitize.py ROOT ROOT/report.json --live`. Use a new absolute child path for ROOT. For a fixture, replace --live with the absolute path of a sibling containing the fictional data. Test both schemas with `python3 -I scripts/release-prep/private_backup_test.py OLD_SCHEMA NEW_SCHEMA` in the same isolation. The separate measurement harness keeps its existing two arguments and pre-created root. If the script fails or is stopped before the copy is clean, a second process removes the copy. After a power cut, the next run from the same checkout removes it first.

- Run `copy_and_sanitize.py` before the first private startup. Recipient recovery can resume a delivery even when dispatch is off. Check the sanitized row counts and foreign keys.
- The sanitizer keeps the rows of saved keys with random secret bytes and prints their fingerprint. Compare it after the schema steps when a step changes their tables. Check the sanitizer list against the schema again when a release adds tables that hold secrets.
- Keep the copy offline and under the Ticket worktree. Reject links that leave the private root before the installer or browser reads copied files.
- Keep each copy home outside the live and executor services, with a memory cap, so that a memory spike cannot reach them. `isolated_unit.py` sets the cap. For a home that you start with `launch_copy.sh`, use `systemd-run --user --scope -p MemoryMax=8G -p MemorySwapMax=0`.
- Use the isolated Linux trial below for every copy unit. The home, machine and installer require `shim/isolation.json`.
- The systemd user manager expands dollar signs in arguments. Write `$$$$` for the shell PID.
- Start long-running Node scripts as a tracked background task with `exec`, so that the recorded PID is the node process and not a wrapper.

## Copy, build and start

- The hosted candidate package comes from a manual dispatch of `typescript-first-install.yml` on staging (`first-install-packages-ubuntu-24.04-<run>`).
- `copy_extra_state.py` copies, as real bytes, the stores that a start or update cleanup deletes (`executor-upload-archive`, `executor-uploads`, `cache/git-mirrors`, `mac-updates`) and every Ticket's `artifacts/` and `logs/`.
- `snapshot_flow.py` needs `release.json` in the rehearsal root. Use the `release` object supplied with the authorized copy. The script holds a reader through shutdown for a WAL-based copy and sets the attempt record aside after retention. Without that, the copy reports an update in progress, and the update pause covers the whole page.
- `update_from_live.py` updates the copy from a home that runs the live release, in the installer's order. Start the copy with `launch_copy.sh` on a copy of the live release folder (`cp -a current/.release-<live sha>`), and admit the hosted candidate package with the live release's code: `<live app>/node/bin/node unpack_and_admit.ts <live app>/server ...`. It re-enacts the installer by hand, so it cannot show the write pause, the home trial or rollback.
- If the Ticket path exceeds the Unix socket limit, use a unique temporary alias in the user service runtime directory. Keep the actual data in the worktree. Pass the alias database path in `extra_env` as `REGULAR_STAFF_DB_PATH`. Give the machine the matching socket as `REHEARSAL_EXECUTOR_SOCKET` and set `executor_socket` in the shim's config for restarts. Remove the alias after the home and machine stop. Set a valid `REGULAR_STAFF_WORKER_UNIT_PREFIX` in `extra_env` if the copy directory name contains punctuation.
- To keep the executor's directory checks on real paths, bind the copied data directory to a short private directory with `REHEARSAL_EXECUTOR_BIND_PATH`. Point the copy machine's saved socket address and `REHEARSAL_EXECUTOR_SOCKET` at that directory. Set the same path in the shim as `executor_bind_path` for restarts. The bind option also disables the copy machine's external network. Check that the home and machine see the same socket inode.

## Run the real installer on a copy

"Harness" means a folder that holds these scripts. The shim reads it from `harness` in its config.

- **Copy-only `systemctl`.** Copy `systemctl_shim.py` to `<copy>/shim/systemctl` and write `<copy>/shim/config.json` (`harness`, `unit`, `update_unit`, `port`, `live_sha`, `machine_policy`, `mach_rev`, `extra_env`). It maps stop and start of the copy unit to `stop_copy.py` and `copy_unit_start.sh`. It serves the server's `enable`, `daemon-reload`, `show` and `restart --no-block` of the copy's `panels-home-update-<hash>.service` by starting the installer in a sandboxed unit. It refuses every other unit and verb, and any argument that names a live unit. Show that with test calls before a real run.
- **Home machine.** Use `enroll_home_machine.py` for a new private credential. Use the actual installed revision and executor build. Supply the candidate executor through the private feed. Check the socket and both leases. The copy lacks agent logins. A refused launch can follow an accepted send.
- **Machine update.** The copy machine runs live's supervisor, which installs runtimes under `<copy>/mdata/updates/releases` and reports the runtime's own revision. `MACH_REV` alone does not make the home machine current, and the press is then refused with "The release has no package for this home machine". Pass the first-install package's `machine/linux-executor-publication.json` and `machine/panels-linux-executor.tar.gz` to `release_publication.py`. The copy machine then really prefetches and switches to the candidate runtime.
- **Packaged upgrade.** Start the private supervisor on the prior installed executor package. Check both the revision and the build ID in its lease against the old publication before you press Install. A source-only child without a build ID can make retained update reports stale.
- **Stop.** `stop_copy.py` takes the unit as a fourth argument and stops only that private user unit after matching its recorded PID and counts only processes in its cgroup. Without it, the installer, which runs the copy's Node, counts as a process that did not stop, and the installer rolls back.
- **Release feed.** The server hard-codes `https://api.github.com`, for the release list and the asset download. On the copy only, run `python3 -I point_at_feed.py <release app folder> <feed port>`. It fails when it finds no address to change. Then rewrite the copy's `manifest.json` digest with `redigest_copy.ts` (the launcher refuses a changed tree otherwise) and restart the copy. Set `REHEARSAL_LIVE_RELEASE_JSON` to the release record supplied with the copy. `release_publication.py` writes a publication for an admitted `.app-next-<sha>`. `release_feed.py` serves it. Set `REHEARSAL_RELEASE_REPOSITORY` for both scripts to match `REGULAR_STAFF_UPDATE_REPOSITORY` in the copy's `extra_env`.
- **Private CA.** For the hosted qualification feed with its private CA, set `REHEARSAL_HOME_ENTRYPOINT=panels` in the copy's extra environment. The packaged CLI retains the proxy and CA settings that the normal launcher clears.
- **Press and watch.** Press with `POST /api/updates/install {"app_sha"}`. `watch_update.py` records health, `writes_admitted`, `write_pause_reason`, the marker and the record. `press_probe.py` also sends an owner message and an ordinary write during the snapshot and reads the machine's lease time.
- **Time to the first accepted send.** Start the update and browser observers first. Run `python3 -I scripts/release-prep/owner_send_outage.py PORT TARGET_SHA CHIEF_CONVERSATION install OUT_JSON` once. The probe makes the press itself, so do not also run `press_probe.py` for that attempt. For Retry, replace `install` with the failed attempt ID.
- **Refusals before the installer.** Hold `flock` on `<copy>/data/update-installer.lock` during the press, or `chmod 0555 <copy>/data/backups`.
- **Forced failed trial.** Set `machine_policy` to `withhold` on a fresh copy. The candidate starts without its machine and fails its trial after 300 s. The installer restores the database and the old release passes its own trial with the machine.
- **Schema proofs.** Run `schema_proof.py` before and after. `rerun_step.mjs` runs one step again inside a rolled-back transaction. For a per-Ticket comparison, copy the installer's pre-step backup (`database.sqlite` plus its `-wal` and `-shm`) before you open it.
- **A second update** needs a later package with a pending schema step, or no snapshot is taken. Build it from a scratch branch (candidate plus a rehearsal-only step) with one `typescript-first-install.yml` dispatch. Patch its provider URLs the same way. Then delete the branch.
- **Cleanup check (Linux).** Copy the workspace machine marker into the private files root after you copy Ticket logs and artifacts. Run `python3 -I scripts/release-prep/cache_sample.py prepare COPY_ROOT REPORT` before you start the private machine. Keep REPORT private inside the worktree. Run the same command with `inspect` immediately before Install and again after the first candidate pass. Check counts as well as equality. Compare the reports with the lease times from `watch_update.py`.

## Measure and check

- Playwright is not installed in the checkout. Install the locked version from `tests/e2e/package-lock.json` under `TMPDIR` and set `PLAYWRIGHT_FROM`.
- `browser_check.mjs` loads each target and times its snapshot. `browser_diag.mjs` diagnoses one pane.
- `old_page_watch.mjs` keeps a page from the live release open through the update. It shows whether the page reloads onto the candidate's screens. Report the first connected Chief pane separately from a full open.
- `post_update_browser.mjs` checks Review and the next Update offer after the real copy update. It presses no real second update.
- `prepare_attempt.py` writes an update record without `deadline_at`. Live's records carry one, and the page shows "Updating…" through a dropped connection only while the deadline is in the future. Use `restart_with_deadline.py` with `restart_watch.mjs` to see what an open page shows during the restart.
- `owner_sends.py` sends one owner message each to the Chief, a Manager and the largest Ticket, and reads each outcome after 5 s and 60 s. On a copy with no machine, sends are accepted and held, so "pending" is expected.
- `attention_timing.ts` times, on a stopped copy, the status that each start publishes for every conversation, and the attention reconcile that a start runs only when dispatch is on. A copy runs with dispatch off, so add the reconcile to the measured downtime.
- `live_updater_paths.py` lists the paths that live's update, lifecycle and Mac runtime code names, and reports which are absent from the candidate tree. Name each absent path. Build outputs and runtime state are expected.
- `sidecar_open.mjs` opens a copy of the metrics sidecar with a checkout's `Store`.
- `desktop_compare.py` compares a tested and a published signed desktop ZIP. Only `package.json` (the version) may differ inside `app.asar`.
- For a separate investigation, `verify_publication_assets.py` compares the permanent release ZIPs with audited Actions digests, the selected installed upgrade inputs, and the Darwin signing transition. It reads downloaded files and makes no GitHub changes. Run it with the release proof directory and an output JSON path.
- `claude_mcp_launch_check.mjs` launches Claude once. It uses the installed Claude default unless `MODEL` specifies a choice. With `MCP=1`, it also reports the status of the historical `panels mcp` command. The current CLI lacks that command, so check the Claude answer separately.
- `bc` is not on VPS 1. Time with Python.

## Probe the iPhone and new routes

Use these probes to investigate a change to the app or its routes. Server publication needs no separate iPhone review.

- `run_probe_server.mjs` starts `server/test_host.ts` on a fresh database from a checkout, runs a probe against it and stops that server by its PID. Run it once for the live commit and once for the candidate, then compare the two JSON files.
- `ios_probe.mjs` sends the requests of the installed iPhone build, of the next build and of a build below the floor. Set `INSTALLED_BUILD` and `NEXT_BUILD`. Set `BELOW_FLOOR_BUILD` to the same unsupported build when you test multiple supported builds. Set `PROBE_VIDEO_FILE` to a synthetic video to send bytes through the installed app's upload route.
- The test host has no trusted ingress, so owner-only routes such as `/api/notifications/apns/live-activity` answer 400 `agent_forbidden`. That proves that the route exists, not that it works.
- Pass `seed_ios_probe.mjs` as the fourth argument to `run_probe_server.mjs` to seed a remote machine and a fractional usage allowance. Set `PROBE_REMOTE_MACHINE` to that fixture machine's ID.
- To check several builds on one server, set `PROBE_NAVIGATION_PROJECTION=8`, `PROBE_COMPATIBILITY_BUILDS` (for example `42,43,44`) and `PROBE_EXPECTED_FLOOR`. Use a supported value for `INSTALLED_BUILD`.
- `native_live_probe.mjs` sends the native page chart readings and opens `/api/live` as several builds. Run it through `run_probe_server.mjs` with `PROBE_CHECKOUT` set to the checkout.
- `new_routes_probe.mjs` checks the desktop notification stream and the client event and connection record routes through `run_probe_server.mjs`.

## Rehearse an upgrade and rollback

Use an authorized sanitized copy of the previous release, isolated from the live home.

1. Record event counts, the last sequence and sample pages in Focus and Full.
2. Run the real installer and measure the pause until the home accepts sends.
3. Check the same pages after the update. If the release builds data in the background, check them before and after it catches up.
4. Check a new send and a late tool result during that build.
5. On a fresh copy, force a failed health trial before acceptance.
6. Check that the installer restores the previous home and its snapshot.
7. Compare the original event counts, sequences and pages on the restored home.

Attach both outcomes and the pause to the release review.

## Isolated Linux trial

Use a private network namespace with only loopback up. Record its owner PID and namespace identity.
Keep the feed, browser and probes in that network. Use a fresh private port for each home.
Keep the private feed on loopback. Do not mount the live home in any trial.

1. Put each copy under `.release-checks/<tag>` in the Ticket checkout. Use separate directories for Update and rollback.
   Use a short lowercase tag. Make an empty directory with that tag under the user runtime directory.
   Put the admitted predecessor executor under `.release-checks/pkg/old/mach`. Create a private `tmp` directory in each copy.
2. Write `shim/isolation.json` in each copy. Set `source` to the canonical copy path and `pid` to the namespace owner PID.
   Set `host_namespace` and `namespace` to the host and private network identities from `readlink` on the respective procfs namespace links.
   Set `baseline` to the full installed SHA. Use the runtime alias for the paths inside the trial.
   Reject all links from copied data before launch. Give the harness only to a trusted operator.
3. Use `python3 -I scripts/release-prep/isolated_unit.py COPY probe COMMAND ...` from the host.
   Call the copy's shim from that probe. Check the alias and source directory identities and socket inodes.
   Each service checks the namespace before and after entry. Bubblewrap hides the host home directories.
   Only the harness, trial directory and its own temporary locks are available there.
4. Before startup, run `history_audit.py DATABASE REPORT` on the sanitized seed.
   After each trial, pass the seed report as the third argument. Check every appended event against the probe receipts.
   Use `retained_files.py SEED TRIAL REPORT` before Retry. Check each expiry against the predecessor cleanup time.
   Keep every private report with the copies.
5. Run `turn_pages.py PORT SEED_REPORT OUTPUT old` before the press. Repeat after rollback with the first output as the fifth argument.
   Use `new` and a separate reference for raw and complete reads on the candidate. Inspect differences across projections.
6. For a late result, invoke `app/node/bin/node HARNESS/late_result.mjs PORT SHA` through the isolated probe.
   Wait for write admission. If the release rebuilds data in the background, start before the rebuild ends. The script adds only a fictional conversation without an assignment.
   It uses the real store while the server advances the cursor. It cannot prove live delivery by an agent.
7. For deterministic intermediate reads, copy the sanitized database to `.release-checks/replay/planner.db`.
   Run `schema_timed.mjs` with the sealed candidate, the disposable database, `backup` and an output path.
   Keep the seed untouched. Use `schema_summary.py` for individual times.
   Run `APP/node/bin/node scripts/release-prep/facts_replay.mjs APP SEED_REPORT` on that fresh offline replay.
8. Keep an unskipped item for the Review check. If all items are skipped, reset one skip only on a disposable trial.
   Use a real document for the browser handoff. A synthetic navigation response can prevent the loopback socket from opening.
9. Stop only the recorded trial processes. Check all private ports, units, mounts and paths.
   Remove every copy, replay and private report. Check the protected live state again.

## Private Linux peer for an Apple Silicon executor rehearsal

A Mac Ticket can rehearse the executor against a synthetic Linux home when the Darwin home cannot take the file upload. Use the existing native test composition through `mac_linux_fixture.mjs`.

- Prepare a private fixture root with a migrated database at `data/planner.db` and the synthetic Manager and conversation. The script creates the credential of Mac 1 in that database. Put the test TLS key at `tls-key.pem` and its certificate at `inputs/ca.pem`.
- Use a loopback-only reverse SSH forward from Mac 1 to an available VPS loopback port. Write the HTTPS origin as seen by Mac 1 to `origin` in the fixture root.
- Set `REGULAR_STAFF_DB_PATH` to the fixture database. Use the fixture root as `TMPDIR` and place Unix sockets under a short private path. Set `REGULAR_STAFF_TEST_MODE=1`, `REGULAR_STAFF_DISPATCH_ENABLED=false`, and `REGULAR_STAFF_APP_SHA` to the exact candidate. Keep the remaining runtime paths private.
- Run `node scripts/release-prep/mac_linux_fixture.mjs <fixture-root> <VPS-port> <managed-file-root>`. Record the PID from `pid`. The process writes `ready` after the listener opens.
- Send only the fixture certificate and the mode-0600 `inputs/machine-credential.json` to the Mac Ticket. The fixture's HTTPS `GET /__fixture/status` returns the lease and completed upload responses.
- After the Mac check, stop the fixture and SSH forward by their recorded PIDs. Check both listeners and remove the private fixture and its credential.

## Compare the account and access upgrade

Run these commands from the checkout under the same isolated Linux network and private user unit as the rehearsal. Use one job at a time.

- For the old saved-key schema, run `node scripts/release-prep/key_rehearsal.mjs SOURCE_DATA_DIRECTORY`. This opens the specified source read-only. Only the saved rows enter an in-memory database. It tests conversion and opening again with and without the files. It prints counts and removes its temporary vault. Use `node scripts/release-prep/restore_keys.mjs` to test actual backups and restores with nine fictional rows.
- Run `node scripts/release-prep/opencode_signout.mjs OLD_CHECKOUT NEW_CHECKOUT` with absolute paths and dependencies installed. The fixture models two provider logins and another provider. Check that the selected logins disappear and the other one remains.
- Keep the sanitized input at ROOT/data/planner.db. Put its disposable copy at ROOT/replay/planner.db and run schema_timed.mjs on that copy only. On Linux the report includes start and end CPU counters, disk bytes read and load. Run `python3 -I scripts/release-prep/compare_rehearsal.py ROOT` for the upgrade from ts_20270208_retire_paired through ts_20270220_command_approvals. Keep only the counts after cleanup.

## Compare saved accounts across the upgrade

Use Node from the release. Both source directories need their server dependencies. Run the fixture from the repository root with the source from before the saved account migration.

```sh
node scripts/release-prep/saved_accounts_test.mjs OLD_SOURCE
```

On the isolated rehearsal, keep the verified pre-upgrade snapshot of the sanitized database. Before any test sends, compare it with the upgraded copy.

```sh
node scripts/release-prep/saved_accounts.mjs OLD_SOURCE BEFORE_DB NEW_SOURCE AFTER_DB
```

The check opens both databases read-only. For each Worker, Manager, launch default and conversation it compares the program, machine, effective account and whether the start accepts that account. It uses each version's own account lookup. The output contains counts only. Missing, extra, changed or blank choices fail the check. It does not test a real sign-in.
