# Backend cards and explicit provider limits

The ten backend routes depend on `BackendHttpRuntime` in `contracts.ts`. Routes never
import provider adapters. They list and validate backends from `backend_ids`, in
driver order, and find a backend's sign-in through `sign_in(id)`; a backend without
one, or without the member a route calls, answers 404. Card reads cache local catalog
facts. Only an explicit usage refresh acquires provider limits. Successful
observations replace cached limits in one short transaction. Failed reads retain the
last successful observation.

`composition.ts` builds the runtime from the driver registry. Each live instance
supplies its card status, its optional sign-in and its optional allowance usage. The
runtime owns the one probe environment every card probe shares, and its shutdown
disposes the registry, which stops each instance's catalog owner, sign-in child and
probes together. Without a registry, the cards come from the built-in manifests and a
recording environment with no executables.

`service.ts` keeps cards and per-backend locks. A transient failure can reuse a
list from the same executable and version. A card that names another account gets none of
it, whatever its login state, and neither does a login that names no account after one that did, or
that follows a card without a login. A card that says nothing about its login keeps the list, with
the login as unknown if the older card had one. A fresh list, removal or authentication refusal supersedes that cache on the executor and the server. A status may
name a freshness key, which Codex and Claude use for local login metadata, so a kept
card goes stale when what it read changes on either home or machine reads. On home
reads, a status that detects upgrades by version tracks the resolved executable's
`real_path` and modification time without running `--version`; in machine mode, it
re-runs `--version` before reusing a kept card. `probe.ts` holds the one card probe
that each driver's `runtime/status.ts` calls with its manifest recipe, identity reader
and catalog reader. A driver with a minimum protocol version can reuse the probe verdict.

The machine checks the version and login together. Model discovery and update lookup can
then run together. An outstanding update lookup uses the same follow-up as reasoning levels.
Settings waits for the advisory. A versioned picker reads the saved change from the live signal.
On reconnect the home reads one account at a time, leaving two slots free for pickers.
A picker can read an account early. The background pass skips it. A new connection
ends the previous pass. A forced setup read after install or sign-in
supersedes a previous refresh. It cannot start or cancel a sign-in.

The saved snapshot keeps the last successful time and failure marks for login and models.
An empty list is a failed read. A compatible previous list stays available with a stale warning.
A list with all choices disabled is a successful read with no available choice. Changes to
profile, account, executable or version prevent reuse. A confirmed sign-out clears old choices.
The home supplies readiness on every card, including cards from older executors. It requires
an installed agent, an enabled model and no confirmed sign-out. Models never prove login.

The apps wait 25 seconds. The home answers both model routes within 20 seconds.
After 18 seconds the picker stops waiting for the machine. The home reports
`readiness.models.loading` only during a read with no selectable model. A second request
or Refresh joins that read. A saved compatible list stays selectable. The machine has
55 seconds for the card, including a 30 second model probe. The home waits up to 60
seconds for the machine and saves its result. The live revision tells open pickers to
read the answer. Settings follows the read without another forced refresh.

A failed request keeps the last good card with a warning. Without a saved card the home
records the failure without a read time. Refresh can try immediately. An ordinary request
can try again after a minute. A change of login replaces an older read. Sign-in and update
requests have their own step limits.

OpenCode and Antigravity give the reasoning levels of one selected model at a time. If the levels
need more than half a second, the machine answers with the names, and the card says
`model_read: "pending"`. The same agent process reads the levels. The home then makes one ordinary
read, which waits for that process. A second `pending` causes no third read. Both reads share the
home's limit for the first one. The level read ends at least 4 seconds before the card deadline, so 4
seconds remain to stop the agent. A newer read, an update or a sign-in check stops it first. An
update and a sign-in check wait for the whole answer.

`model_read` is optional. Absent means that nothing is missing, or that the machine does not say.
`levels_missing` means that a model gave no levels in time. `model_refused` means that the agent
refused to open a model. A refusal also adds a fixed diagnosis, and missing levels do not, because
a model refusal explains a missing choice. Login depends on separate authentication evidence. An ID that the agent called invalid stays on the machine. Later
reads of the same agent, version and account leave it out until the agent accepts it. A finished list
with missing levels stays the kept card, so Refresh is the way to ask for them again.

Production uses the machine catalog on the home and each joined machine.
The machine watches the executable and package manifest directly for writes.
Parent watches cover file replacement and switches of intermediate links. File events and
new launches trigger a version check for one backend. A change sends an authenticated
notice to the home. The home requests a fresh card through the normal relay and saves
it for open pickers. A read that started before the change cannot satisfy that request.

`bundled.ts` also makes a first install, from the manifest's `account_install`. It fills a new
folder, checks the version, the driver's version floor and its `program_check`, and then moves
the `current` link. `BackendSnapshotService.install_backend` takes the backend alone, so code
without a person can call it. The owner check is in the home's route. `environment.ts` uses this
copy only when the override, PATH, the account's tool folders and the vendor's own place find
nothing.

`keep_release_copy.ts` makes a copy from the files of an older release, which still carried agents.
The new machine runtime runs it before it takes over
(`server/executor/machine/runtime/keep_previous_agents.ts`), with the environment that the previous
runtime had. So it finds the copy that was in use. An error stops the update.

The machine selects the updater from the current installation. An in-place update
holds new starts on that installation and its aliases until the last Worker exits
and the update finishes. Cancel releases held starts before the write.
A managed npm copy uses a fresh directory and a link switch after the version check.
The machine removes old releases after the last launch or command releases them. Only the machine reads administrator
commands. No request supplies an executable or arguments.

The HTTP signal stops the request. The executor owns an admitted update.
The installer timeout starts when the command starts, independent of the queue.
`commands.ts` owns each detached command group. Abort, timeout, and shutdown kill
that group and wait for its direct child's exit. Completion does not wait for a
descendant to close inherited pipes. Server shutdown stops commands before record
closure. HTTP transports use `redirect: 'manual'`, so a redirect cannot resend a
usage credential.

Sign-in session timestamps accept `Date` or an ISO 8601 string with optional
microseconds. A source with microseconds must supply the string, and
the response preserves it exactly. A `Date` retains its millisecond precision.

`machine_catalog` supplies the `RemoteCatalogSource` for Tickets on another machine;
with an executor the production bindings return its live or last offline catalog.

Test mode composes no production provider: instances read no catalog, login or
account, and production process and HTTP doors refuse test contexts before any
external action. The test host in `server/test_host.ts` uses a fixed
`TicketModelSnapshots` source (`testing/ticket_models.ts`).
