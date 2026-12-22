# Executor

The home side of extra machines and the wire that both sides share. [docs/executor.md](../../docs/executor.md) describes the whole system.

- `registry.ts` holds one `home_transport.ts` endpoint for each machine. The endpoint owns its mailbox, presence, inbox, file transfers and runs.
- `app_transport.ts` defines the HTTP routes that machines call. A machine opens every request.
- [machine/](machine/README.md) is the code that runs on each machine.

`wire.schema.json` is the message contract for both sides. After a change to it, regenerate `wire.generated.ts`, then check it:

```sh
node server/executor/tools/generate_wire.ts
node server/executor/tools/generate_wire.ts --check
```

The home accepts machines one protocol version older or newer than its own. A protocol change must keep the previous version's messages valid.
