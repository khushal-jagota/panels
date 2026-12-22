# Machine code

This code runs on every machine, Linux and macOS. Names that say Mac here are about macOS only, such as launchd and the signed launcher.

`run.ts` starts the supervisor or the host, and `host/service.ts` puts the parts together. `runner/` runs Workers, `mailbox/` takes commands, `storage/` keeps the outbox and command journal, `transport/` talks to the home, `updates/` and `runtime/` replace the release, and `packaging/` builds it.

Installed machines start from `../mac/entrypoint.ts`. Do not move it. The [installation document](../../../ops/mac-executor/typescript-installation.md) gives paths and owner steps.

To change the server address of a machine by hand, run:

```sh
panels executor server-address --url https://server.example
```

To give a new Manager ID an existing Manager folder, stop the executor. Then add the ID and the folder name, as key and value, to `manager-workspaces.json` in the executor root.

## Command runs

`../../command_runs/machine.ts` runs command runs. The mailbox queue admits a run before the journal finishes its command with an owed output, then starts it. The journal replay hands owed run outputs back to it: a run that this process does not hold reports "interrupted", or sends the result that its run record holds. A run uses the Worker supervisor with a record keyed by the run, not by the Ticket. Its process gets a child ID and capability for the gateway. The gateway lets one request through from it, the credential read at `/api/command-runs/credential`, which it sends to the home's `/api/executor/command-runs/credential` as that run. It refuses every other request. The run keeps each value it read in memory, and `redaction.ts` writes `[redacted:NAME]` in its place in `output.md` and `log.txt` before either is written. The lease says `command_runs: true`. Quiescence for an update counts running commands. A run that arrives while admission is sealed reports "not started" at once.
On macOS, the launchd proxy's exit status and the run's output pipes are not proven by a test yet.
