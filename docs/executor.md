# Extra machines

Extra machines let Workers use files, apps, provider sign-ins and permissions away from the home. The home keeps the Tickets, conversations and work record.

Both the home and a machine can run on Linux x86_64 or Apple Silicon.

## The pieces

Every conversation runs through the machine code of its machine, also on the server's own machine. A Ticket names its machine. Other conversations keep the one they started on.

Machine code opens every request. It leases, polls its command mailbox on the home, and sends results back. Machine code handles provider sign-in, skill links, process supervision, workspaces and [application previews](previews.md). Each machine uses its own [provider logins and model lists](usage.md).

```
 Extra machine                            Home
  credential, lease ────────────────────▶ presence
  command poll ◀───────────────────────── command mailbox
  journal, results, outbox ─────────────▶ Tickets and conversation record
```

A machine normally reaches the home at its HTTPS origin, where the Tailscale login proves the request. Machine code on the home's own machine and account can use the local executor link instead. That is a socket at `executor-link/server.sock` in the server's data folder. It serves executor routes and the identity check only, never owner authority.

The `panels` commands of an agent reach the home through its machine code. They carry the same authority as those of a local agent.

## Adding a machine

In Settings → Machines, choose Add a machine. It shows the join command and credential once. `panels machine join-command` does the same from a terminal with owner authority. With `--server-machine` and no name, it issues the home's own machine a credential, which replaces any earlier one.

The joining machine needs `curl` and Python 3.11.8 or newer. The command installs the home's release of the machine code as a user service. A credential serves one machine, and `panels machine replace-credential` invalidates the old one.

See the [Mac](../ops/mac-executor/typescript-installation.md) or [Linux](../ops/linux-executor/installation.md) installation notes for paths and recovery.

On a Mac, the service starts a launcher app signed with the project's Developer ID. macOS ties folder permissions to that identity. A move from Apple Development to Developer ID signing can require macOS consent again.

Each Mac Worker runs as its own launchd job. After the job is removed, a sweep stops same-user tools that still carry its environment marker. A tool can clear the marker and survive. Linux uses cgroups.

While the original Mac's one-time credential handover is open, the home trusts the owner login, not the device. Another device under that login can take the credential. Replacing the credential recovers from this.

## Commands and output

A command waits in the mailbox, and a prompt counts as delivered only when the native agent accepts it. The machine journals each command before it runs it, so a duplicate returns the saved result. A prompt that may have reached an agent is not sent again. A lost reply leaves a write uncertain, and a timeout does not prove that it failed.

Events and messages go into a durable outbox and reach the home in order. If delivery keeps failing past its window, the machine keeps the content and shows the failure in its local status and log.

Ticket files travel apart from messages, so a file can arrive after its message. Only the Ticket's `artifacts/` folder syncs to the home. The rest of the Ticket folder stays on the machine. To send a file the other way, use `panels send-message --ticket TICKET_ID --file PATH`. The file does not land in `artifacts/`.

A silent machine shows as away, and its work waits there. It keeps its output for later delivery. [Folder cleanup](environments.md#ticket-scratch) follows the home's Ticket state.

A graceful server restart leaves machine code and agent turns running. An executor restart keeps the journal and outbox, and then the home recovers interrupted turns.

## Moving the server

The owner or Chief can move the server to another attached machine. The owner uses Settings → Machines → "Move the server here" and gives the new server's HTTPS address and port. The owner supplies the route and certificate.

The old server copies its state to the new machine while writes pause. The new server starts held and takes over only after it verifies the files, database, health and a test job. A failure before the switch removes the new copy.

The old server then only answers with the new address. **Its folder is still in use.** The machine code there keeps its identity and work folders in it, so its Tickets, the Chief and the Managers continue on that machine.

Afterwards, "Move everything" can move unfinished Tickets, active Managers and the Chief to the new machine. Each gets a [fresh conversation](tickets.md#where-the-worker-runs). [Operator notes](../ops/panels-environments/README.md).

## Updates and health

Extra machines never hold up a home update. Each machine updates itself once the home runs a new release with a changed machine payload. A failed update restores the previous version.

Machines report service and Worker failures to [Diagnostics](vps.md). The stall checker watches outstanding waits, and a separate watchdog can alarm when the checker stops. Presence cannot tell a sleeping machine from a stuck one.

## Code

- `server/executor/`: protocol, transport, mailboxes and files.
- `server/executor/machine/`: machine code and packaging. Installed machines start from `server/executor/mac/entrypoint.ts`.
- `server/machines/`: machines and credentials.
- `server/server_link/`: server identity and address checks.
- `server/server_move/`, `server/executor/machine/server_move/` and `server/installation/move.ts`: the move.
- `server/stalls/`: wait checks and watchdog.
- `server/environments/linux_executor/` and `server/environments/updates/machine/`: installation and updates.
