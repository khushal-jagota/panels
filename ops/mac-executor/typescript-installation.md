# Apple Silicon machine code

An Apple Silicon machine joins with the same command as a Linux machine.
The owner gets the command and a private credential from Settings → Machines. A terminal with owner authority can use `staff machine join-command`.
The machine needs macOS 15 or newer, a graphical login, Tailscale, `curl`, and Python 3.11.8 or newer.
Install a supported Python with Homebrew if needed: `brew install python`.
The machine needs no Node, no Xcode tools and no signing identity.

## What the join does

The command downloads `scripts/regular_staff_install.py`, which fetches the release's `panels-mac-runtime` artifact and starts the join step
(`server/environments/mac_executor/join_main.ts` and `join.ts`).
The join refuses an existing installation. If a step fails, it removes what it made, and its error includes the last launch error.
It writes these fixed paths:

| Item | Path or identity |
| --- | --- |
| Install | `~/Library/Application Support/RegularStaffMachineProgram` |
| Fixed Node | `~/Library/Application Support/RegularStaffMachineProgram/supervisor/node/bin/node` |
| Fixed bootstrap | `~/Library/Application Support/RegularStaffMachineProgram/supervisor/server/executor/mac/entrypoint.ts` |
| Manual console | `~/Library/Application Support/RegularStaffMachineProgram/bin/panels` |
| Signed app | `~/Applications/Regular Staff Computer.app` |
| App executable | `~/Applications/Regular Staff Computer.app/Contents/MacOS/Regular Staff Computer` |
| Bundle identity | `com.panels.executor.typescript.app` |
| LaunchAgent | `~/Library/LaunchAgents/com.regularstaff.machine.plist` |
| Job label | `com.regularstaff.machine` |
| State | `~/Library/Application Support/RegularStaffMachine` |
| Credential | `<state>/machine-credential.json` |
| Unix socket | `<state>/run/executor.sock` |
| Launch logs | `<state>/logs/launch-agent.{stdout,stderr}.log` |
| Updated runtime | `<state>/updates/releases/<revision>-<archive-sha256>` |

It loads the job in the `gui/<uid>` domain.

The job runs a launcher app (`server/executor/machine/packaging/launcher_main.ts`) that the release signs with the project's Developer ID.
macOS keys folder permissions on the designated requirement of that app, which for a team signature names the bundle identity and the team.
An installation from the earlier manual procedure keeps a launcher that the owner's Apple Development identity signed.
If the app is missing or fails before a Worker's provider starts, the Worker uses bare Node and logs one warning.
The next complete machine update installs the release launcher. This one-time signing change can require new macOS consent for each protected resource.
Do not add entitlements or clear macOS consent records.
Apple explains the stored requirement check in [TN3127](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements/).

## Operate an installed machine

Use the manual console for executor commands, for example `"$HOME/Library/Application Support/RegularStaffMachineProgram/bin/panels" executor health`.
Use `executor quiesce --exit-when-ready` before a planned stop.
Require committed exit, zero work counts, and exit of the recorded runtime before you unload the job with `launchctl bootout`.
If startup fails, retain the state and logs. Use the recovery procedure below when SQLite reports version zero.
Never snapshot or restore provider credentials or databases.

## Preserve a failed first initialization

An existing outbox with SQLite `user_version=0` is incompatible. TypeScript refuses it before a lock or storage mutation.
A failed fresh initialization can leave this file. The refusal deliberately preserves evidence and possible work.
Version zero alone does not establish that the directory contains no work.
Do not delete the database, its WAL, its SHM, or the state root to force another start.

An update moves an earlier join to these names, and links stay at the old folders. Until then, it has `~/Library/Application Support/Panels/executor-typescript` and the job `com.panels.executor.typescript`. Their LaunchAgent is `~/Library/LaunchAgents/com.panels.executor.typescript.plist`. For an earlier join, use that folder for `TS_ROOT` and that job label for `TS_JOB` below.

Check the state folder before recovery. The following defaults apply to new joins.

```sh
TS_ROOT="$HOME/Library/Application Support/RegularStaffMachine"
TS_PANELS="$HOME/Library/Application Support/RegularStaffMachineProgram/bin/panels"
TS_NODE="$HOME/Library/Application Support/RegularStaffMachineProgram/supervisor/node/bin/node"
TS_PACKAGE="$HOME/Library/Application Support/RegularStaffMachineProgram/supervisor/server"
TS_JOB='com.regularstaff.machine'
EVIDENCE="$HOME/Library/Application Support/RegularStaffMachineProgram/recovery-evidence-$(date -u +%Y%m%dT%H%M%SZ)"
```

The evidence directory must be new and outside the state root. Its parent must already exist.
Check the resolved root, the console, and the evidence path before a service action:

```sh
"$TS_NODE" --input-type=module - "$TS_ROOT" "$TS_PANELS" "$EVIDENCE" <<'JS'
import { existsSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
const [root, consolePath, evidencePath] = process.argv.slice(2);
if (![root, consolePath, evidencePath].every(isAbsolute)) throw Error('Absolute reviewed paths required.');
const state = realpathSync(root), consoleReal = realpathSync(consolePath);
const inside = (base, value) => {
  const expected = statSync(base, { bigint: true });
  for (let path = value; ; path = dirname(path)) {
    const actual = statSync(path, { bigint: true });
    if (expected.dev === actual.dev && expected.ino === actual.ino) return true;
    if (path === dirname(path)) return false;
  }
};
const evidenceParent = realpathSync(dirname(evidencePath));
if (inside(state, evidenceParent) || existsSync(resolve(evidenceParent, basename(evidencePath))))
  throw Error('Evidence must be a new destination outside the state root.');
console.log({ state, console: consoleReal });
JS
```

First, quiesce only the reviewed TypeScript installation:

```sh
REGULAR_STAFF_EXECUTOR_ROOT="$TS_ROOT" "$TS_PANELS" executor quiesce --exit-when-ready
```

Require committed exit, zero work counts, and exit of the recorded TypeScript process.
If the command refuses or the socket is absent, stop the recovery procedure.
A missing socket is not proof that no work exists.
For a failed first launch with no ready service, the owner must review startup logs and the exact job state instead.
Proceed only after the owner confirms that this is that failed first initialization, no process owns the root, and no work was admitted.
Do not force an unknown process to exit.
After that confirmation, unload only this TypeScript job to prevent a restart during recovery:

```sh
launchctl bootout "gui/$(id -u)/$TS_JOB"
```

Preserve the entire stopped root, including all SQLite WAL and SHM files, before inspection.
Use a new private evidence directory. Refuse an existing backup destination.

```sh
umask 077
mkdir "$EVIDENCE"
ditto --rsrc --extattr "$TS_ROOT" "$EVIDENCE/state-before-version0"
ditto --rsrc --extattr "$EVIDENCE/state-before-version0" "$EVIDENCE/inspection-copy"
```

Inspect the second copy only. A read-only SQLite connection can still need SHM state.
The first copy remains the untouched recovery baseline.
Read the logical database with its copied WAL, rather than inspect the main file alone:

```sh
"$TS_NODE" --input-type=module - "$TS_PACKAGE" "$EVIDENCE/inspection-copy/spool/outbox.sqlite3" <<'JS'
import { createRequire } from 'node:module';
import { lstatSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
const [packageRoot, path] = process.argv.slice(2);
if (!lstatSync(dirname(path)).isDirectory() || lstatSync(dirname(path)).isSymbolicLink()) throw Error('Refusing non-directory inspection spool.');
for (const suffix of ['', '-wal', '-shm']) {
  try { if (!lstatSync(path + suffix).isFile()) throw Error('Refusing non-regular inspection file.'); }
  catch (error) { if (error.code !== 'ENOENT' || suffix === '') throw error; }
}
const Database = createRequire(resolve(packageRoot, 'package.json'))('better-sqlite3');
const db = new Database(path, { readonly: true, fileMustExist: true });
try {
  const version = db.pragma('user_version', { simple: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(row => row.name);
  const items = tables.includes('items') ? db.prepare('SELECT COUNT(*) AS count FROM items').get().count : 0;
  console.log({ version, tables, items });
  if (version !== 0 || items !== 0) throw Error('Not an empty version-zero initialization. Preserve all work.');
} finally { db.close(); }
JS
```

The owner must also review the full root inventory and first-launch logs.
Unknown tables, blobs, command journals, ready markers, admitted work, or incomplete evidence stop this procedure.
A zero item count does not authorize removal of unrelated files.
After the owner confirms an empty failed initialization, move its database files aside together. Do not delete them.
Keep the recovery directory outside `spool`, because the spool refuses unknown legacy contents.

```sh
FAILED="$TS_ROOT/recovery/version0-$(date -u +%Y%m%dT%H%M%SZ)"
if test -L "$TS_ROOT/recovery"; then printf '%s\n' 'Refusing recovery symlink.'; exit 1; fi
mkdir -p "$TS_ROOT/recovery"
mkdir "$FAILED"
for suffix in '' '-wal' '-shm'; do
  source="$TS_ROOT/spool/outbox.sqlite3$suffix"
  if test -e "$source"; then mv "$source" "$FAILED/"; fi
done
```

Start the job again only after this recovery review:

```sh
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/$TS_JOB.plist"
```

Preserve the evidence and moved files until the owner closes recovery.
