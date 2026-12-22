# Deployment

A release pull request into `main` builds and checks sealed packages for Linux and Apple Silicon. Both platforms support a full home and a joined machine. The release Ticket [selects extra checks](../scripts/release-prep/README.md#choose-checks-for-the-release-pull-request) from the risks since the last release. The pull request must state that choice even when no extra checks apply.

For changes to installs, updates, packages or stored data, the Ticket selects the installed upgrade on each affected platform. This check exercises Update, a joined machine, an agent turn with a file and large conversations. A failed or skipped selection blocks publication.

```text
staging PR or push → server and web suites
PR into main → native builds and startup checks + selected checks
             → record choices, tested tree and package hashes
merged main → match that record → sign and check Mac package → publish checked archives

owner presses Update → copy and check snapshot if required → drain accepted sends → stop
                     → catch snapshot up → select release
                     → start trial → home machine answers → record success → reopen writes
                                   ↳ failed trial → restore data and release → verify previous home
```

The server publishes the installed release and its accepted client versions through one metadata answer. Clients identify their installation and software version. The server retains the last reported version for each device. Older installed manifests without a release number or parts omit those fields.

## What it is made of

The TypeScript Linux builder rebuilds browser assets from source, then removes build tools and unused platform binaries before it seals the archive. The Linux executor uses the same builder. Installation consumes the sealed archive and runs no source build.

- **Publication.** Hosted machines check each sealed home and executor. The publisher checks the evidence and the committed [iOS review](ios-compatibility.md). GitHub keeps the checked archives, manifest and evidence as permanent release assets. The desktop release keeps its place as GitHub’s latest release. Regular Staff downloads a complete release. The owner presses Update to install it. The host never builds code.
- **The sealed release.** Archives plus a manifest that names the server, the built screens, and the machine code for each system. The manifest records identities from the checked packages. Each machine identity comes from its payload files, executable permissions, links, and fixed dependency inputs. Release provenance stays separate. The signed Darwin launcher and Node distribution are checked external inputs. Their bytes remain part of the machine identity. The server archive holds the TypeScript server with its Node packages and native libraries, and the built browser app. It holds no agent. An older release carried Claude Code and Codex, and [the update keeps those copies](conversations.md#agents-from-an-older-release). The packaged Node runtime starts the home and its installer. The build check downloads its own Claude Code and Codex, starts each one through the packaged app, and records the versions. Which packages, state folders, files, and admission commands that means come from the backend drivers' manifests, not from lists in the release tooling. Once sealed, the archive never changes.
- **Machine compatibility.** When selected, native checks prove that the oldest supported machine updates through the real channel. They also prove that the previous build leases, runs a turn, and delivers its result to the candidate server. Wire checks protect compatible changes, and the update channel stays at version 1. Independent builds must produce the same machine identity. Retained archives define the supported floor. The [baseline procedure](../ops/machine-release-baselines.md) describes their custody.
- **The live tree.** The service enters the selected release through `app`. Immutable release directories share a filesystem with that link. Data, logs and credentials stay outside the release.
- **The installer.** The independent service runs the installer and Node from the pinned previous release. Its request and journal live outside the release.
- **The attempt record.** One small file beside the live data, outside the database and its backups. It says what one press of Update is doing and how it ended, with the time of each step. The update card and the deployment status that the iOS app shows read it. It is the one file that crosses versions, so every version ignores what it does not know and keeps it when it writes.

The release pull request builds the Mac launcher with an ad hoc signature. The Ticket can select a signature rehearsal and a clean join independently. On `main`, the signer signs the qualified launcher with the Developer ID and submits it for Apple notarization. It checks that only the signature and its build identity change. It swaps the signed app with the previous launcher in a disposable installation and starts a worker. The home must accept that exact signed package before publication. The other archives go to publication unchanged.

## What a release needs from the host

A release brings its own Node packages, so installation never runs a package installer.

Linux supplies the glibc loader and the system libraries listed in the runtime contract. The host supplies credentials and media tools such as `ffprobe`. Credentials live in the host's service environment and agent homes, so replacing the app never replaces them. Each release states its needs in a versioned runtime contract, and Regular Staff checks the host against it before it offers the release. Regular Staff accepts only version 2, the Node release.

An update checks a new release the way a normal installer does: against what the release says about itself, never against what the running version expects. The archive must match the receipt, the unpacked tree must match its own manifest, contract and inventory, its launch files must exist, and the host must meet its contract. The running version does not run release code before the swap. The installer's health check after the swap, with rollback, proves that the release runs. The heavier probe, which loads every server dependency and runs the backend tools, belongs to publication, where it checks a release that the same code built. On Linux and Mac, that probe first resolves the server entrypoints’ static runtime imports inside the package without application execution.

Claude, Codex and Antigravity conversations use owner-maintained CLIs outside the release. App installation does not change those versions. SDK dependencies keep their API pins, while CLI qualification checks the protocol that Regular Staff uses instead of an exact version number. These checks cannot guarantee compatibility with every future CLI update. See [Conversations](conversations.md) for the owner update controls.

The platform adapter owns service identity, independent installer launch, and installer source. Linux uses a separate systemd unit. A Mac home uses a separate LaunchAgent in the graphical login session. Both launch the coordinator from the retained release. The same coordinator selects the new version, checks the trial and restores the previous version on failure.

The previous published updater reads permanent GitHub Releases. The release tag retains the package revision from qualification. Its receipt records the main run that published those bytes, and its audit records the pull request and main commit. Older homes that only read GitHub Actions need a retained intermediate release while its artifacts are available. Attempts that already name Actions artifacts retain their original source and expiration.

### Which release is trusted

Four parts choose a release: the installer script, the updater, the server move and the setup in the Mac app. They follow the same rules:

- The release comes from the repository `khushal-jagota/panels`. Its `publication.json` proves a push to `main` that `publish-typescript-release.yml` built, and names each package file on the release. The updater, the move, the script and the Mac app find that repository by its permanent GitHub ID.
- The newest publication date on any page wins, if that release has a package for this system. Otherwise the next one is checked. The server move and `--revision` ask for one exact revision.
- A release on the way that fails a check stops the choice, so nothing installs. The server then says why in its update status.
- Each redirect stays on HTTPS, and a saved GitHub token goes only to GitHub's API.
- A home package has at most 4 GiB packed and 8 GiB unpacked. Machine code has at most 2 GiB packed and 4 GiB unpacked.

The updater and the move share `server/environments/release/published_releases.ts`. The script and the Mac app cannot import it. `server/environments/release/testing/published_releases.json` holds fictional releases and fixed files with the expected answers, and the tests of each part read it. A rule change therefore starts with a case there.

**A first install needs no release list.** GitHub gives its list only some times in an hour to one internet address, and an office or a data center shares one address. The installer script, a machine join and the setup in the Mac app therefore first read a file at a fixed address. The permanent GitHub release `installation-files` holds a copy of each release's `publication.json` under its commit, and the newest one as `newest.json`. A join asks for the commit of its home. The others ask for the newest.

- The identity checks are the same as above. The package comes from the address that contains the release's tag and the file name, so GitHub can give only that file of that release. Its hash must match.
- An install does not see which commit the tag points to. The publisher checks that, and only then writes the files.
- If GitHub gives no file or no package, or if the release has no package for the system, the install uses the list with all its checks. Releases from before these files take this way.
- If the file or the package fails a check, the install stops. It never goes on to the list.
- "Newest" follows the order of the builds on `main`, so a second run of an older build does not go back.
- The fixed address contains the name `khushal-jagota/panels`. Keep that name on GitHub. If another person gets it, the Mac apps that people already have trust the files of that person.

The updater and the server move use only the list. `installation-files` is a pre-release and never the latest release, and every reader of the list skips it. The [release guide](../scripts/release-prep/README.md#withdraw-a-release) says how to withdraw a release.

A home from before the rename of the repository has the old name in its service file. The server reads that name as the new one and leaves the file as it is. A release from before 13 December 2026 names the old repository, so it cannot be installed again. A failed update does not install a release: it puts the kept version back.

## How an install happens

**Getting ready.** When clients read update status, the server checks GitHub at most once every 15 minutes without a token, or once a minute with one. It takes the newest [trusted release](#which-release-is-trusted) that has a package for its system. It does not need the original Actions artifacts or run records. For a release it is not running, it streams the archive to disk, checks its fingerprint against the receipt once, and unpacks it beside the live app on the same disk. It checks that the unpacked release names itself as the receipt does and that the host meets the release's runtime contract, and keeps the matching Mac runtime. A release accepts a database at its own schema revision or at an earlier revision on its own step chain (the Python baseline's last revision, or an earlier TypeScript schema step). An older revision, or an unknown, ahead, or divergent one, is refused, and a backup does not change that. Only then does the card show **Update available**. After a failed release check, the screen shows that it could not check for updates. Discovery retries on its next pass. Only one waiting release is kept.

**The press.** One owner action selects the target release. A repeated press for the same active target returns its attempt. The server has one write gate. The press closes it to new sends at once and gives accepted messages 30 seconds to reach their agents. The update then closes ordinary writes and continues. Only the holder of a pause reopens it, so an update cannot reopen a server move. Update status exposes whether writes are admitted and what holds them. The app covers its screens during an update and reads status until writes reopen and compatible screens start. If a write crosses the pause, an explicit refusal before admission preserves its input for recovery. An uncertain network outcome never triggers an automatic repeat. The restarted home drops undelivered messages from the queue and shows their outcome in the conversation. A running turn uses the ordinary interruption and recovery path.

**Service files.** One description in the code says how the operating system starts and stops the home. While the home is stopped, the new release writes its own version over the installed files. It keeps the environment of each file, which holds the ports, paths and keys of that home. It does not touch systemd drop-in files. The old files are saved first, and they come back if the new home does not start. A machine update does the same for the service of its machine. The previous release runs the installer, so a change to this process works from the update after it.

An update treats running work as a restart does. Every agent runs through machine code, including the Chief, the Managers and the Tickets of the server's own machine. Agents therefore keep their processes and deliver results after the home returns. If a Chief or Manager turn did not survive, startup gives that conversation one recovery prompt. An interrupted Ticket gets a resume step, and a lost background task gets its notice ([Conversations](conversations.md)).

The trial marker keeps ordinary writes closed. The new server receives fresh credentialed leases on the local executor socket. Until the enrolled machine completes the exchange, the trial health endpoint stays unavailable. The installer checks the candidate SHA and attempt ID before it records success and reopens writes.

The independent installer owns acceptance and rollback under its lifetime lock. Reading update status cannot settle an attempt from its age or the running SHA.

**The installer.** Both the offer and the press compare the database revision with the candidate’s ordered steps. A pending schema or stored-data step requires a [snapshot](backups.md). The first enrollment of an older home also requires one because it stores a machine credential. Other updates skip the backup and its checks on both platforms. A failed trial then selects the previous app without a database restore.

For a database change, the installer requires a checked copy of the stopped database before the first change. Each step runs in one transaction. Before commit the installer checks foreign keys in the affected tables and their dependents. After commit it checks the affected tables and the schema. A failure triggers rollback. Damage during a step outside those tables can escape detection until the next full backup. On the first conversion from a real app directory it atomically exchanges directory entries to pin the old release. Later selection replaces one symbolic link with a rename.

A new database starts from the release's complete schema seed. A release refuses a database at a revision its own history does not contain.

A Mac home selects the separate home artifact for its operating system and architecture. Its installer checks the exact installation and stops its home and backup jobs before replacement. It starts the backup job again after home health passes. The service definitions and attempt record stay outside the selected app. Release jobs use fixed executable search paths. The first-install command selects one sealed release for the server and the machine code on its own machine. It starts separate services, connects them through the local executor link, and checks server health and an accepted machine connection. Provider logins stay with the machine code. A failed installation stops only its new services and removes only its own files. See the [Mac procedure](../ops/mac-home/installation.md).

The press sets a deadline that covers preparation and the longest install. Before launch, the installer gets a deadline for the actual steps and any required restore.

## What can be undone

- **Before the stop.** A refusal leaves the running app untouched and the attempt failed with a plain reason. A snapshot that fails leaves the app unchanged, and the installer starts it again.
- **During the trial.** If the candidate fails, the installer stops it, restores the required snapshot, selects the previous release and checks its health. A failed recovery leaves writes closed and records the reason.
- **After commit.** The database is never restored automatically. A later code rollback is a new install and does not rewind data. A previous app refuses to start on a database at a different revision, so going back after a schema step needs that update's backup restored while the service is stopped, and data written after the step is lost.

If the installer is interrupted before acceptance, its service manager can restart it to reconcile the saved attempt under the lock. It puts back any required snapshot and the previous service files, and then the previous selection. If the home starts first, the app makes the same decision and the same return. The running server cannot replace its open database, so it asks for a restart. If the record, the marker and the selected release do not agree, writes stay closed for a manual repair. Do not delete the update marker (`data/update-barrier.json`) by hand. Without it, the home refuses to start while its update has no result. After acceptance it preserves the newly committed data. Diagnose failed rollback from the installer journal and retain both releases and the snapshot.

The installer records success before it reopens writes. On failure it records the cause and the outcome of restoring the previous version. The update screen names the current step and the time since the press. The server reports both on the attempt. If the connection stays down past the deadline, the screen says that the update is taking longer than usual. The attempt record determines success or failure. Once the server, compatible screens and selected machines are ready, the screen shows “Updated.” and hands back. If a machine needs more time or fails, the browser hands back without that notice. The sidebar offers a retry for failed machines and shows “Updated” for eight seconds once all targets for this attempt are current. A confirmed Mac update also waits for the [Mac app](desktop.md#app-updates) to finish.

## The server and each machine

The server keeps its own update attempt. Each registered machine keeps a separate state and retry. A home checks that a Mac package's signing proof names the archive and build in the receipt, and refuses any other extra file. The previous home prepares machine packages before it installs, so a new home prepares once more a package that earlier home code refused. A new offer does not erase a failed machine's retry. The server compares machine content identities and skips unchanged builds and their downloads. A known target build requires a matching machine identity. Older publications without machine build identities use the machine’s reported application revision to recognize completion.

The machine channel retains targets for absent machines. Machines reconnect promptly when the command channel breaks. The local machine must still complete both authenticated contacts before writes reopen. Changed machines activate only after the server succeeds. Each machine reports the selected build as soon as its supervisor accepts it. A machine failure leaves its previous runtime available. Each machine keeps two runtimes: when its supervisor accepts a new one, it deletes all but that one and the one it replaced. The home keeps two packages for each machine platform: each preparation deletes all but the prepared package and the one in use. Linux archive readiness survives a server restart through validation of the retained archive.

The sidebar offers one Update button. The confirmation dialog explains the restart and shows any agent interruption or affected device warning. After a failed server update, the full-screen view shows the recorded failure and offers to retry or continue when Regular Staff is available. A machine failure shows the name of one machine or a count of failures. One action retries all failed machines that have a retry target. The [sidebar card](sidebar-cards.md) shows the failure before a newer offer.

The server builds the words and machine summaries in `server/environments/updates/logic/card.ts`. Browser, desktop and iPhone use them. Older clients still use the earlier card fields and actions. A server older than the card still uses the existing client fallback. See the [update API](../server/environments/updates/README.md) and [Extra-machine updates](executor.md#updates-and-health).

## The desktop app

The macOS desktop app has its own workflow, separate from the home's publication. On a push to staging or `main`, or a manual run, a GitHub-hosted Mac builds it, signs it with the Developer ID of the Blue Door Labs team and the hardened runtime, and sends it to Apple for notarization. Then it staples Apple's ticket to the app and checks the result with Apple's own tools, so that a Mac opens the download with no warning. For each branch, one run works at a time and only the newest one waits, so a newer push replaces a run that has not started. The signing certificate and the notarization key are repository secrets, set once ([steps](../ops/desktop/signing.md)). The run keeps the signed zip as the `panels-desktop-mac` artifact for 30 days. The CI run number sets its version, `0.0.<run>`.

A push to `main` that touches the app's paths also publishes the signed shell and updater metadata as a public desktop release. The app prepares Mac updates in the background. The Mac app's Update button can include the verified Mac build and restart into it after the selected server and machine updates finish. A manual run produces private proof builds and publishes no release.

The screens follow a separate route: the app takes them directly from its selected server. The server names its installed digest and serves the matching files, independently of publication metadata or GitHub Releases. The app verifies each copy and reloads only after the server and installed bridge fit it. See [The desktop app](desktop.md) for screen trust, recovery, and the bundled baseline.

## The private route

Publication never changes Tailscale Serve. A separate manual workflow restores the private route if it is lost.

## Decisions that shape it

- Build once, prove those bytes, install the same bytes.
- A push publishes. Installation requires a separate action by the owner or the Chief on the owner’s behalf.
- Running work never blocks, pauses, or delays an update. An update is a restart, and restart recovery resumes the work.
- Do the slow work before the press: download, check, and unpack while Regular Staff keeps working.
- The installer depends on nothing it replaces: host Node, its own copy of its code, and its own service job.
- Data is restorable only until the new app is proven.
- Every attempt ends, and nothing waits for another machine.

## Development checkouts

Development dependencies and runtime state stay separate from the installed app. `scripts/dev` launches npm without a filesystem safety scan.

The archive digest detects damage after a write. If a write reaches the installed tree, leave it in place and report it. Never clean the installed tree to force an install through.

## Code

- `.github/workflows/publish-typescript-release.yml`: publication. `recover-private-route.yml`: route repair.
- `.github/workflows/desktop.yml`, `desktop/`: the desktop app, its checks and its signed build. `ops/desktop/signing.md`: its Apple secrets.
- `server/environments/release/`: building, sealing, runtime admission, the boot proof, and the receipt.
- `server/environments/updates/provider.ts`: reading publications and streaming downloads. `service.ts`, `routes.ts`: getting ready, the press, and the update status. `logic/card.ts`: the card's words. `failure_notice.ts`: the owner push for a failed update.
- `server/environments/updates/attempts.ts`: the attempt record. `installation.ts`: the installer's start. `server/environments/updates/installer/`: the standalone installer.
- `server/environments/updates/machine/`: updates for external machines, Linux and macOS, and their progress. `updates/darwin/`: Mac home updates.
- `web/src/components/ShellStatus.svelte`, `web/src/lib/updates/`, `ios/Panels/Features/More/Updates/` and `desktop/server_update_page/`: the clients that draw the card.
- `server/installation/service_definition.ts`: every service of a home and of a joined machine, and the list of their files.
- `scripts/dev`: the npm launcher for development.
- `ops/panels-environments/`: the other user units of the VPS.

_Last verified: 2026-12-21._
