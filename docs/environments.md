# Environments

An environment is one running Regular Staff server with its own state: a database, files, logs, locks, and a loopback port. The VPS hosts live, staging, Ticket servers, and the Apple review demo. A local checkout on any machine is the same shape. This page says which servers exist, what separates them, and who runs what on the host.

A Regular Staff home can run on Linux x86_64 or Apple Silicon. Each platform supports the complete home, including joined machines, attachments, conversations, and updates. The VPS layout below describes one installation.

New homes use `com.regularstaff.home`. Linux uses `~/.local/share/regular-staff-home` and reserves `~/.local/share/regular-staff/` for the desktop app. Setup on a rented server creates the account `regularstaff`. A new Linux join uses `regular-staff-machine` under the account's data directory and starts `regular-staff-machine.service`. A new Mac join uses `~/Library/Application Support/RegularStaffMachine` and `com.regularstaff.machine`. Older installations move to these names, see [the move to the new names](#the-move-to-the-new-names).

Live, staging, and Ticket servers on this VPS run as the existing `vps` account. Each has its own directories and launch environment. Provider logins stay in that user's Codex, Claude, and Antigravity homes.

The [Apple review demo](../ops/panels-demo/README.md) runs as a `vps` user service that sees none of the home folder except its own read-only copy, and has no network beyond the socket it is handed. It serves fictional work from a database that resets nightly. The demo has no executor and refuses machine enrollment. Review can read unread message text. Chat can read the recorded output of a finished tool call. Both reads refuse POST, and file downloads stay blocked.

```text
~/Deployments/Panels/current/{app,data,logs}   live: the installed release, no Git
~/projects/Panels/Panels/                      source; staging state under data/environments/staging
<ticket worktree>/data/                        one Ticket server's private state
<any checkout>/data/                           a local server's state
```

## What each one is

- **Live.** The installed release from [Deployment](deployment.md), run by a systemd user service on loopback port 8767 behind the existing Tailscale Serve route. Only the verified service manager can stop it by signal. Workers never stop the server that hosts them. The interactive `staff` command on the host follows the installed app.
- **Staging.** A foreground server from the source checkout with fake data that persists between runs. It runs only while someone needs it and has no service. `staff environment prepare`, `run`, and `reset` manage it.
- **Ticket servers.** A Worker runs its own server from its isolated git worktree with private runtime state. The TypeScript test server uses the private temporary directory described below. Regular Staff never publishes one through the live app. Work the owner must see is a file in the live Ticket tree or a [preview](previews.md). The Worker stops its server when active work ends. Regular Staff owns the worktree and its later removal, as [Ticket scratch](#ticket-scratch) describes.
- **A local checkout.** One source checkout with its own Node dependencies, one loopback server, and one SQLite file under `data/`. It runs the source, not a sealed release. The install steps are in the repository README.

Live and staging are registered environments. Regular Staff validates them together: one live environment, distinct ports, and no staging root inside the live tree. Ticket servers and local checkouts are outside that registry. Their isolation is the checkout and their private `REGULAR_STAFF_*` paths. [`AGENTS.md`](../AGENTS.md) holds the setup rules agents follow. A second isolated server on one machine is set up with [ops/runbooks/isolated-server.md](../ops/runbooks/isolated-server.md).

Each development checkout installs its own Node dependencies with `npm ci`, separate from the installed release. A Worker's `npm ci` goes through a small wrapper that Regular Staff puts first on the Worker's PATH. It keys the install by the lockfile, `package.json`, `.npmrc`, `patches/`, the flags, and the Node and npm versions. When another checkout on the machine already installed the same inputs, the wrapper hard-links that `node_modules` into this checkout instead of installing again. Otherwise it runs the real `npm ci` and adds the result to the cache. Shared files are read-only, so a tool that edits one in place fails instead of changing other checkouts. Other npm commands, `--dry-run`, npm workspaces, packages with root install scripts other than `patch-package`, and `REGULAR_STAFF_NPM_DEPENDENCY_CACHE=off` run the real npm unchanged. The cache sits in `<executor root>/cache/npm-dependencies`, and workspace cleanup removes entries unused for 30 days. Packaged backend CLIs use the checked-in lockfile.

## The move to the new names

An older home or join has `panels` in its folder and service. Its next Update moves it. A link stays at each old path until the version that removes the old names.

- **A home in its usual folder** moves only at the end of its own Update, after the new version holds (`server/environments/folder_move.ts`). It holds the interrupted turns of its computer until then, so each turn stops one time, and the apps show one Update. It first waits up to five minutes until no computer is in the middle of an update. If that is not enough, the next Update tries.
- **The work runs in its own service** outside the home, `com.regularstaff.home-move` (`server/installation/home_move.ts`). It writes its list and its report beside the home, in `<new folder>.move/`. After a loss of power it goes on where it stopped. If the home does not answer at its new place in five minutes, it goes back to the old one. The next Update tries one more time. After that the home keeps its old folder, and a card says so.
- **A joined computer** moves in its own update. The programs of the agents move with it.
- **The sign-in of an added Claude account on a Mac** is in the keychain, and its entry has the path of the login folder in its name. The move copies the entry to its new name and removes the old one when all works. The way back returns the newest sign-in. From a locked keychain nothing is copied, and the person signs in to that account again. A card names the account (`server/executor/machine/runtime/moved_paths.ts`).
- **A home in a folder that a person chose** never moves by itself. Machine code of the same account and its agent programs also keep their names until the person moves that home (`server/executor/machine/runtime/chosen_home.ts`).

The move also changes the paths that agents need to find an old chat (`saved_paths.ts` in each driver). It never copies `~/.claude.json` or `~/.codex/config.toml`. The old text of the service files is in the list of the move, in a folder that only the account can read.

A person can move a hand-made home in `Panels/current` on Linux, and can give any home that moved its old names again. Use the Node of that home:

```sh
NODE HOME/app/server/installation/move_home.ts HOME            # shows the list
NODE HOME/app/server/installation/move_home.ts HOME --start    # needs a good backup from the last 24 hours
NODE HOME/app/server/installation/move_home.ts HOME --back     # the way back, on each kind of home
```

`--start` refuses while a backup runs, because the stop would cut it off. Another service that does not start afterwards never sends the home back. The report names it, and the next service starts. If the program of the move cannot start, its list and its service file are as before, so nothing moves at the next login.

The way back works after later updates too, and refuses while one runs. After it, the home never moves by itself again.

## The server state folder

The server state is one folder, normally `data/`. It holds the database, the connections key and logins, served files, skill files, and private push and update secrets. Database rows also hold managed skill text. Disk copies of that text can accompany their supporting files.

Settings describe the machine and are written again after a move. The state inventory excludes settings, provider logins, locks, sockets, process records, updates, metrics, caches, transfer uploads, and old backups. Private Ticket worktrees stay outside the served-file inventory. The server deletes abandoned transfer uploads before its first transfer service starts, while it holds exclusive runtime ownership.

An explicit `server_root` resolves from the settings file. Server file paths resolve from that folder. An absolute `REGULAR_STAFF_DB_PATH` selects its parent as the root unless `REGULAR_STAFF_SERVER_ROOT` also specifies one. This lets an isolated command select its own state. The database stays directly inside the root so every database-adjacent file owner agrees on the folder.

Full-state checks use the same SHA256 file hashes and exact file-list comparison as ordinary backups. The full check requires a stopped, checkpointed database. The [backup page](backups.md) describes the smaller nightly scope. Installation and recovery procedures live in [the operator guide](../ops/panels-environments/README.md).

## The operating-system boundary

The home uses one platform contract for service identity, app-child launch, process evidence, private sockets, locks, and resource collection. The Linux adapter preserves the existing systemd and kernel operations. Shared installation paths keep explicit configuration and current defaults. Runtime selection separates the operating system, architecture, and home or executor role. Existing archive formats and integrity checks stay the same. A Mac executor archive cannot become a home release.

An Apple Silicon Mac can run a home from source in the owner's login session. Its launchd job owns the supervisor and app process group, so a hard supervisor crash does not leave the app behind. Private short sockets support long installation paths. Separate launchd jobs run verified backups, proof-bound maintenance, and stall alarms through the existing commands. Logout stops the home, and sleep makes it unreachable. A sealed release uses the same custody. Its app stays separate from data, logs, and Ticket files. See the [Mac installation procedures](../ops/mac-home/installation.md).

Login Items shows the five jobs of a Mac home as one row, "Regular Staff". For this, each start file names the desktop app, under its ID and its earlier ID, and starts through a small program that our team signed: `app/launcher/Panels TypeScript.app`. The job of the machine starts the copy in its own folder. On a new home that folder is a copy of the home package, and from the first update of the machine on it is the package of the machine code, with `launcher/Regular Staff Computer.app`. The program stays between launchd and the supervisor. It passes on the stop signal and the exit code. The package of the home gets a program that is already signed, from `server/environments/release/mac_start_program.zip`, because nothing signs that package after its checks. A changed or unsigned program stops the build. A home that was installed before this has start files with no app name. Each update reads the home's own start file and keeps its form.

A home does not link skills in the provider account folders. Machine code links them. A disposable home can use private provider folders and omit the shared account command through the installer. At startup, an installed home removes only its own old links from those folders, and it keeps every other entry.

The home links workspace skills and removes its old account links on an awaited worker thread, so file removal does not block the event loop. Startup waits for this work before normal work starts.

Eligible Ticket folders use directory descriptors for safe removal on Linux and Mac. Replacement directories and symlinks cannot redirect recursive removal. Unknown ownership, unpublished work, or uncertain process retirement retains the folder. Retirement retries keep the same checks and recorded scratch snapshot.

Both the home and the joined machine carry Node 26 on Linux and Apple Silicon. On Linux an older supervisor can start the new machine code with the computer’s Node 22. The machine switches to the Node in its own package before loading any native modules. If startup fails, the supervisor can still start the previous code with its original Node.

On Mac the first installation and the separate update LaunchAgent use native TypeScript. The installer stays outside the app that it replaces. Its jobs run only during the graphical login session.

A failed health trial returns to the previous app and snapshot record. This rollback can discard later record writes and does not prove preservation of active work. Native process evidence supports local previews and metrics. The Mac executor remains separate. Linux checks do not prove Mac behavior.

Mac home publication requires a hosted Apple Silicon build and proof of the sealed archive. The proof admits its native dependencies, starts the real home, checks readiness, and confirms a clean stop. Publication binds the uploaded archive and proof to the same source revision and workflow attempt. The home archive contains the server, provider packages, web assets, and installation recipe. The archive supplies Node. The Mac executor archive has a separate identity and cannot substitute for it. It leaves out the Claude Agent SDK's bundled Claude program, because machine code always names the Claude it runs. The home archive keeps it.

Process supervision covers every conversation that a machine's code runs: Chief, Manager and generic conversations as well as Workers. It uses exact identities and durable custody for bounded shutdown and scoped cleanup proof. Unknown cleanup retains a fence. On Linux, delegated cgroup v2 child groups keep each supervised process and its descendants inside a separate cleanup boundary; hosts without delegation retain a cleanup fence. Everything shares the home service resource domain, and only Workers lower their priority and give up the protected OOM score before the backend starts. Separate Worker units and slices do not apply. [Conversations](conversations.md#worker-processes) owns the details. Each supervised process has a record in `run/worker-processes`. When machine code starts, it deletes a record and its lock seven days after the process ended, but only when the command journal proves that this exact agent stopped or was refused. Without that proof, the record stays, because the Ticket cannot start again without it.

The contracts and OS adapters live in `platform_runtime/`. Domain policy stays in lifecycle, preview, conversation, and environment code.

## How a server is configured

Defaults live in `config.yaml`. An installed home keeps its own values in `data/config.yaml`, which updates leave alone. Every value there can be overridden by the matching `REGULAR_STAFF_*` environment variable. A change takes effect after a restart of the server. For example, `"read_threads_lists": false` moves the reads of `GET /api/tickets` [back to the main loop](product.md#where-it-runs). Test-only switches are environment-only on purpose. Stream heartbeats, database lock waits, and shutdown grace periods use fixed values in code. The background poll interval remains adjustable. Startup does not create an empty logs folder. Status and cleanup can inspect existing logs. A server with dispatch enabled owns the readiness, measure-source schedule, and manager-wake loops behind one machine lock, so a second server on the same lock never becomes a second scheduler.

Our settings had two other prefixes before: `PLAN_*` and `PANELS_*`. The code reads only `REGULAR_STAFF_*`, but each entry program first takes the settings under both names (`server/core/setting_names.ts`), and each program that it starts gets both. So programs of an older and a newer version can start each other, and a script or service file of a person keeps working. If the two names have different values, the new name counts. If one of our programs wrote both, the value that somebody changed afterwards counts. An update writes both names into the installed service files and the files that a person put beside them. A return to the previous version puts the old files back.

A server can record a default workspace path for new conversations. Machine code checks that path on the execution machine. How a conversation picks its folder is in [Conversations](conversations.md).

Regular Staff can [install a missing agent](conversations.md#install-an-agent) in the machine account when the User signs in to it. No release carries an agent. An update from an older release [keeps the agents that it carried](conversations.md#agents-from-an-older-release).

Live and staging launches rebuild the process environment from a fixed allowlist instead of inheriting the caller's. Each backend driver's manifest contributes its own variables, home folder, and skills folder to that list. Live passes only named settings and provider keys from its service environment. Staging keeps the user's home, locale, terminal, and path, drops stray `REGULAR_STAFF_*` values, adds validated credentials from its own file, and sets the paths it owns. Credentials are never written into a manifest or printed.

## Host automation

The live service comes from the description in `server/installation/service_definition.ts`, and each update corrects it. The user units in `ops/panels-environments/` cover two daily timers:

- **Backup.** Takes a verified snapshot of live data with the installed app. See [Backups](backups.md).
- **Cleanup.** Runs `staff environment cleanup --apply`: rotates oversized Linux logs, truncates live Mac logs in place, removes expired backup temporaries, and prunes old verified backups. Machine code cleans [Ticket files](#ticket-scratch). It re-proves every target when it runs and never stops a process or removes an environment or the installed app.

## TypeScript test server

Run the test server from the Ticket checkout. Its state must stay in the Worker's private `TMPDIR`, outside the deployment tree. The TypeScript test database check rejects deployment paths. The production smoke also needs its `--state-root` outside that tree.

From the checkout's `server/` directory, create a private state directory and a fresh, bootstrapped database. The database command refuses an existing file. Choose an available loopback port before the last command. If another process takes the port, choose another and retry.

```sh
TEST_SERVER_ROOT=$(mktemp -d "$TMPDIR/panels-server.XXXXXX")
mkdir -p "$TEST_SERVER_ROOT/home" "$TEST_SERVER_ROOT/workspace" "$TEST_SERVER_ROOT/logs" "$TEST_SERVER_ROOT/backups"
printf '{}\n' > "$TEST_SERVER_ROOT/config.yaml"
env -i PATH="$PATH" TMPDIR="$TMPDIR" REGULAR_STAFF_TEST_MODE=1 node installation/database_main.ts "$TEST_SERVER_ROOT/planning.db"
TEST_SERVER_PORT=18739
env -i PATH="$PATH" HOME="$TEST_SERVER_ROOT/home" TMPDIR="$TMPDIR" \
  REGULAR_STAFF_CONFIG_PATH="$TEST_SERVER_ROOT/config.yaml" \
  REGULAR_STAFF_DB_PATH="$TEST_SERVER_ROOT/planning.db" \
  REGULAR_STAFF_LOGS_DIR="$TEST_SERVER_ROOT/logs" REGULAR_STAFF_BACKUP_DIR="$TEST_SERVER_ROOT/backups" \
  REGULAR_STAFF_WORKSPACE_ROOT="$TEST_SERVER_ROOT/workspace" \
  REGULAR_STAFF_DISPATCHER_LOCK_PATH="$TEST_SERVER_ROOT/dispatcher.lock" \
  REGULAR_STAFF_SERVER_CONTROL_SOCKET="$TEST_SERVER_ROOT/control.sock" \
  REGULAR_STAFF_PORT="$TEST_SERVER_PORT" REGULAR_STAFF_DISPATCH_ENABLED=false \
  REGULAR_STAFF_NOTIFICATIONS_ENABLED=false npm run test-server
```

A fresh database opens in [the setup of a new home](home-setup.md). To open the app instead, delete `unfinished_setup.json` beside the database, or send `POST /api/home-setup/finish` with the body `{}`. It has no Worker types until you hire the Coding Manager.

The command runs the normal server in test mode with an empty environment apart from these values. Stop it when the work ends. The Worker runtime owns the temporary directory and removes it when the backend process ends. The production smoke uses a populated fixture, the production server and private home machine code connected through its local socket; this test server uses a fresh database and the test-mode composition.

## Offline adapter checks

A local adapter check must reach nothing beyond loopback. A pointed environment variable cannot ensure that: Panels strips it from the agent environment, and an agent can route to its own hosted provider from its saved login. So the test-only helper `server/drivers/testing/network_isolation.ts` denies the network itself. It runs the private loopback fixture, the agent and every descendant inside one bubblewrap sandbox — the same `bwrap` sandbox the demo uses (`ops/panels-demo`) — with user, network, pid, ipc and uts namespaces, a loopback-only network, a filesystem whitelist, a minimal explicit environment and every capability dropped. It verifies the boundary before it starts the fixture or the agent, and it refuses to launch when the boundary does not hold. The pid namespace and `--die-with-parent` reap every descendant when the sandbox ends.

The verified boundary is: only the `lo` interface (read through `ip`, and a failed read is a refusal, not a pass), no non-loopback route for IPv4 or IPv6, `CAP_NET_ADMIN` dropped, a minimal environment with only allowed base names and specific listed synthetic inputs, and every sentinel proven absent. Each reserved documentation address must fail closed with positive no-route evidence (`ENETUNREACH` or `EHOSTUNREACH`) before the agent starts; a connection, a refusal or a timeout keeps the launch closed. A sentinel socket is proven absent by its missing pathname (`ENOENT`), with no connection attempted; a present pathname, a timeout or an unexpected error fails closed. Host homes and host sockets are absent because the sandbox mounts only the needed system paths, a curated set of individual `/etc` runtime files, and the exact source files it runs — not the rest of `/etc` or this whole folder. The agent's supervision root (`REGULAR_STAFF_WORKER_PROCESS_ROOT`) is set internally to a private, writable directory inside the sandbox tmpfs (`/run/panels`), and a caller cannot override it. Loopback stays usable, so the fixture works. The outer `bwrap` launcher runs with a minimal explicit environment and a trusted absolute `bwrap` path, because `--clearenv` cleans only the environment inside the sandbox.

This is a synthetic verification tool, not a real-adapter runner. The launch is constrained to the bundled synthetic probe: the probe's argv is built internally, and a request that asks for any other command or argument is refused at the launch point before anything runs. What is enforced, tested and not available, precisely: the confinement is the network namespace, which gives the sandboxed payload and its descendants only a loopback interface with no route off it; the mount namespace hides host homes and sockets; all capabilities are dropped. The proof covers exactly this traffic: loopback connections to the private fixture succeed, and synthetic IPv4 and IPv6 connects to reserved documentation addresses fail with no-route errors; the private sentinel socket is absent and the supervision root is private and writable — no real remote destination and no real credential. What is **not** available is an explicit per-socket-family filter: a seccomp program would be a bespoke low-level sandbox, which is out of scope, and route and interface reads do not exercise every socket family. So the helper runs the synthetic probe only and is **not** certified to run a real adapter (`REAL_ADAPTER_ISOLATION_READY` is `false`). Running a real adapter needs an enforced address-family restriction through a supported mechanism, or verified equivalent host confinement, before it is enabled.

Run the standalone proof directly: `node server/drivers/testing/network_isolation.proof.ts`. It proves the gate with synthetic inputs and, where the sandbox is available, runs the synthetic probe as a three-generation tree. It prints each skipped check on its own `skip` line, separate from the `ok` passes, ends with the pass and skip counts, and prints the enforced/tested/unavailable assurance summary. A caller invokes the synthetic check without naming a command — the probe argv is internal — and reads the outcome:

```ts
import { run_in_loopback_namespace } from './network_isolation.ts';
import { NetworkBoundaryNotIsolated } from './network_isolation_boundary.ts';

try {
  // No payload command: the bundled synthetic probe runs. An arbitrary command would be refused.
  const outcome = await run_in_loopback_namespace({ payload_env: { REGULAR_STAFF_PROBE_SENTINEL: 'ok' } });
  if (outcome.timed_out) throw new Error('the check did not finish inside the bounded wait');
  if (outcome.payload_exit !== 0) throw new Error(`the probe exited with ${outcome.payload_exit}`);
  // outcome.boundary holds the verified loopback-only evidence the probe ran behind.
} catch (error) {
  if (error instanceof NetworkBoundaryNotIsolated) {
    // Isolation did not hold, so the probe never started. error.violations lists each reason.
  }
  throw error;
}
```

The limits are real. The helper needs Linux with `bwrap` and rootless user namespaces. Where those are unavailable the proof prints a skip for each sandbox check and the review stays a source read. The wait is bounded; a timeout kills the sandbox and reaps the whole tree. The helper is test-only. It does not change the production launch path, the production provider probes, or user traffic.

The private record root above belongs to this helper's own probe. A separate script that passes no root to supervision gets the root of its own process, and in a Worker shell that is the running executor's. Use the command below for such a script. Record-only means that the script creates a record, cancels it with `cancel_unspawned()` and starts no process. Save the script at the path in the first line.

```sh
CHECK_SCRIPT="$TMPDIR/record-check.mjs"
(
  : "${TMPDIR:?}" &&
    test -f "$CHECK_SCRIPT" &&
    CHECK_ROOT=$(mktemp -d "$TMPDIR/record-check.XXXXXX") &&
    mkdir -m 700 "$CHECK_ROOT/home" "$CHECK_ROOT/records" &&
    env -i PATH="$PATH" HOME="$CHECK_ROOT/home" TMPDIR="$CHECK_ROOT" \
      REGULAR_STAFF_WORKER_PROCESS_ROOT="$CHECK_ROOT/records" \
      node "$CHECK_SCRIPT"
)
```

Keep the `&&` chain: a failed step must stop the command before the script starts. Set the private root here, on the process that calls supervision. A driver can filter it out of its child environment, and supervision then uses the root of the calling process. An inherited root wins over the database fallback. Without any root, supervision refuses only if the environment passed to it has no `REGULAR_STAFF_DB_PATH` either. This command separates records only. It does not isolate the network, and it does not permit an agent launch.

## Ticket scratch

Regular Staff owns each Ticket's workspace. A Project can store a Git repository URL and optional default branch. A Ticket without a Project, or in a Project with no repository URL, gets a plain work folder. Before repository work starts, it creates the branch and the `worktree/` folder inside that machine's Ticket files folder. The sibling `artifacts/` folder holds documents and evidence. One module, `server/files/logic/ticket_folder.ts`, names these paths for the server, the executor and the Worker. The Worker's role text gives the artifacts folder and its served link form, and `REGULAR_STAFF_TICKET_ARTIFACTS_DIR` names the same folder for scripts. The shared home setup also gives the Ticket folder a `logs/` folder, which holds the record of the checkouts and the lists of problems, and a CLAUDE.md and an AGENTS.md that explain it. Managers and the Chief get the same home setup (`server/agent_homes/`), each with their own short router file and a `rules/` folder. Regular Staff creates each of these only when it is missing, so the agent's own edits last across restarts. While memory is on, the next start removes the standard request for problem lists only if its words still match. When memory is off, new files get the request. Existing files keep their text. It keeps existing logs and edited sections. TypeScript Workers start in the Ticket folder on the home and on other machines. Their checkout stays inside `worktree/`. Later turns reuse the workspace or [restore a missing checkout](projects.md#what-the-folder-and-repository-do). They install dependencies, commit, push, open pull requests, and perform approved merges. They do not create worktrees or remove Ticket files.

New Ticket checkouts on every machine are independent partial clones of the Project's stored repository URL and default branch (or the remote's HEAD branch when none is set). Preparation stops if the remote cannot be cloned. Each machine keeps one bare mirror per repository in its machine cache folder (`<executor root>/cache/git-mirrors`). The home's server folder keeps none. A [Project](projects.md) can start the first fetch early. The Ticket refreshes the mirror under a lock and clones with `--reference <mirror>`. Cold and existing mirrors both receive the ordinary 30-minute fetch allowance at launch. It packs any loose objects, hard-links the packs into the checkout and removes the borrowing link. The checkout stands alone and shares the history on disk. Each linked pack is marked kept, so Git's tidy-up in the checkout leaves it alone. With Git 2.48 and later, each linked pack is also marked as from the remote, so a later fetch does not copy the history again. When a running Ticket gets one more repository, its machine clones from the remote alone, without the mirror. Other agents can start during that download, because only the last local step holds the workspace lock. If the mirror cannot be made, or a link fails, for example across disks, the clone uses the remote alone. A mirror refresh, rebuild or removal never breaks a checkout: a removed mirror's disk comes back when the last checkout that links it ends. The cleanup report counts only the disk that a removal frees. Workspace cleanup removes mirrors unused for 30 days and orphaned partial mirrors, and skips any mirror that is locked. Older linked worktrees stay attached to their original repository until their Tickets end and cleanup removes them.

On Linux, Codex can initialize in the Ticket home while Git prepares a new checkout. The executor waits for the private copy and the home server’s registration before it opens the thread or accepts Worker commands. If checkout fails, the executor stops the transport. Resumed sessions and recovered branches keep the usual order.

On macOS, managed Ticket Workers receive an Xcode configuration that enables a shared compilation cache beneath the executor root. The cache survives Ticket removal. Each checkout keeps its own DerivedData and build products, so concurrent builds share cached compilation results without sharing writable build directories. The configuration preserves the native account's existing Xcode configuration. Hosted Xcode 26.6 checks prove reuse of SDK compilation results across checkouts. Project-source cache keys still contain private build paths, so this does not prove project-source reuse or Wren's Xcode 27.1 build times.

Workers remove disposable build output after its last use and check that origin holds their commits before Done.

Mac Workers shut down and delete simulators they create by exact UDID after last use. For a Manager handoff, the Worker passes the UDID and deletion duty to the next Worker. For a clone from `staff simulator clone <SOURCE_UDID>`, the Worker first runs `staff simulator handoff <UDID>` to cancel automatic cleanup.

After Done or deletion, the Mac can recover abandoned clones through signed records and fresh home approval. It waits for idle work and checks for shutdown before deletion. Shared devices and devices known only by name stay untouched. Unresolved records expire after 14 days for manual review.

Codex and Claude use real disk scratch at `~/.pw/<ticket-id>-<six hex characters>` on Linux and macOS. This short path leaves room for Unix sockets. `TMPDIR`, `TMP`, and `TEMP` point there, and the launcher removes it when the backend process ends, including failed startup. A fresh backend folder replaces other scratch folders for the same Ticket. If another process keeps writing into a folder, removal gives up after 1.5 seconds and logs a warning that names what remained. That folder stays until the next start or retirement of its Ticket. It never fails a stop or a start. Retirement removes the scratch recorded before that workspace detached, so a later retry preserves fresh backend scratch.

Scratch belongs to one backend process. Regular Staff can remove scratch of a process that is no longer current. Scratch preparation and removal run on awaited worker threads. A cancelled start waits for preparation and removes its exact new directory before it releases ownership.

Tools that follow the temporary environment use this scratch. Commands that name `/tmp` or `/var/tmp` still use those host paths. Workers must use `TMPDIR` or a tool's explicit temporary-folder setting. A Manager gets the same scratch, at `~/.pw/<manager-id>-<six hex characters>`. The Chief and an agent that reviews keep the temporary folder of their execution machine. Their folder, `~/.pw/<conversation-id>-<six hex characters>`, holds only the sockets of `tmux` and `screen`. Host storage and age cleanup remain operator policy.

The checkout stays private. File access and artifact transfers exclude it, and backups already exclude the files tree. Development checks admit only the managed checkout while they continue to reject storage shared with the installed app. Projects without a repository use an ordinary Ticket workspace.

Regular Staff checks Ticket folders to reclaim disk space. The date when a Ticket reaches Done sets both its list order and the seven-day wait for its files. Later messages and tasks leave that date alone. A reopened Ticket loses its Done date. Backlog permits removal of only the private, rebuildable `build-cache/`. Resume or reopen cancels pending cleanup. The Worker rebuilds missing output as needed.

A Ticket with [several repositories](projects.md#what-the-folder-and-repository-do) keeps or loses all its checkouts together. The record in `logs/` names the branch and commit of each one.

The home and the machine check ownership and active work before removal. Cleanup waits for Worker setup, turns, open requests and background tasks. The same rule protects the home copy of another machine’s artifacts. If work runs past day seven, the next safe pass can clear the files after that work ends.

- On the first safe pass after Done, Regular Staff clears the private `build-cache/` and untracked and ignored checkout files. Shared caches keep their own schedules.
- Regular Staff records the branch and commit in `logs/` before checkout removal. A branch, tag or pull request on origin proves publication. If Git cannot confirm that, or a checkout holds a Git stash, only the code and its history wait until day seven.
- At day seven, Regular Staff clears everything except `logs/`, even unpublished work. This includes the artifacts. Stage text and proposals survive, but links to removed files expire. `staff file get` says when that is the reason.
- For an ended Ticket, Regular Staff first gives our own user full rights to its own subfolders that lack them, for example in an unpacked container image. They stay open, because Git leaves out a folder that it cannot read and still reports a clean checkout. It follows no link. A closed subfolder of another user keeps the whole Ticket folder.
- Deletion skips the wait and the Git check. A deletion marker tells cleanup that a folder belongs to a deleted Ticket. Unknown folders stay in place.
- A [cloud computer](cloud-computers.md) clears no Ticket folder. It goes as a whole, after the home asked for work that only it has. For a deleted Manager, only its checkouts count as such work, and not its notes, rules and logs.

Cleanup protects other Tickets’ checkouts and external worktrees. It checks the folder identity under the same lock that protects Worker starts. Retries remove only the detached copy. The server and CLI share exclusive access to each pass.

Before removal of an ended Ticket's folder, Regular Staff checks that the Ticket is still ended. It never commits or pushes on a Worker's behalf. A failed Worker custody proof preserves the folder and produces a report. Legacy scratch outside the Ticket files root remains in its original location for owner review.

Tickets deleted before migration have no reliable end record, so their old folders remain for review. Each machine uses authoritative lifecycle state from the home, not absence from a local cache. See [Executor](executor.md).

A move of the server to another machine is one owner action ([Moving the server](executor.md#moving-the-server)). Renaming the account or changing Tailscale Serve is operator work outside this code.

## Status

`staff environment status` reads the local filesystem and process list without calling the server. The graphs are a separate system, [VPS](vps.md).

## Decisions that shape it

- One Unix user and real provider homes. Separation is by directory and launch environment.
- Live is the installed release, never a checkout.
- Staging and Ticket servers run only while needed.
- Launches rebuild their environment from an allowlist rather than inheriting stray settings.

## Code

- `server/ticket_workspaces/`: workspace records and shared machine-side filesystem operations.
- `server/environments/registry/`: the registry, its rules, and launch environments. `server/environments/vps_status/`: status and cleanup.
- `server/core/config.ts`: configuration and `REGULAR_STAFF_*` overrides. Machine workspace paths remain values until machine code uses them.
- `server/lifecycle/`: server lifetime. `server/executor/machine/skills/`: machine-owned provider skill publication.
- `server/installation/` and `server/environments/release/mac_home*.ts`: native first-home installation and sealed Mac home publication.
- `ops/panels-environments/`: user units, timers, and the host wrapper.

Named execution destinations and physical workspace identity are separate. A Ticket’s `machine_id` names the machine that runs its Worker. `WorkspaceIdentity.machine_id` identifies one local physical data tree. Workspace registration binds its folder to the conversation on that destination. A display edit never rotates either identity.

_Last verified: 2026-11-22._
