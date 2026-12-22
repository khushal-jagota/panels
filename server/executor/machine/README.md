# Machine code

This code runs on every machine, Linux and macOS. Names that say Mac here are about macOS only, such as launchd and the signed launcher.

`run.ts` starts the supervisor or the host, and `host/service.ts` puts the parts together. `runner/` runs Workers, `mailbox/` takes commands, `storage/` keeps the outbox and command journal, `transport/` talks to the home, `updates/` and `runtime/` replace the release, and `packaging/` builds it.

Installed machines start from `../mac/entrypoint.ts`. Do not move it. The [installation document](../../../ops/mac-executor/typescript-installation.md) gives paths and owner steps.

To change the server address of a machine by hand, run:

```sh
panels executor server-address --url https://server.example
```

To give a new Manager ID an existing Manager folder, stop the executor. Then add the ID and the folder name, as key and value, to `manager-workspaces.json` in the executor root.
