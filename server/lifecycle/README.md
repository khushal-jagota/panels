# Lifecycle

The supervisor runs the server as one replaceable child process and restarts it through a control socket. Start at `supervisor.ts`. A managed Linux service refuses a bare INT, TERM or HUP signal. Stop it through its service manager, which runs `stop_main.ts`. A foreground launch accepts ordinary signals.

The refusal protects against an accidental broad process stop, which took the live server down on August 15 and October 20, 2026. It does not protect against a hostile process under the same account. A broad stop can still end the application child. If the startup fails before systemd marks the service active, systemd can skip the stop command, so a graceful stop is not sure there.

The stop command proves its right with a private capability. The capability and its path must never reach the application, an agent, a log or a backup.

`server/installation/service_definition.ts` describes every service that the operating system starts. It gives the home, its machine code and a joined machine 90 seconds to stop. systemd applies that value to each stop phase, and launchd to the whole stop. The update installer waits 120 seconds, so the operating system ends the rest before that.

On Linux these services end with the service manager of their user. [Keep Linux services running](../../ops/mac-home/installation.md#keep-linux-services-running) says what protects that manager and what starts it again.

The home has `KillMode=mixed`. systemd signals only the supervisor, and the home ends its own processes in order. When the supervisor ends, systemd kills what is left. Agents run in the service of the machine code, so a stop of the home does not reach them.

Keep the stop times in this order:

| Boundary | Seconds |
| --- | ---: |
| APP grace | 30 |
| APP hard phase | 45 |
| Exact Worker-unit force ceiling | 55 |
| Supervisor APP fallback | 60 |
| Managed stop client | 80 |
| Outer service stop | 90 |

## Trial on a copied database

- `REGULAR_STAFF_DISPATCH_ENABLED=false` disables automatic work.
- `REGULAR_STAFF_NOTIFICATIONS_ENABLED` controls notification delivery separately. Without it, notifications follow dispatch.
- `REGULAR_STAFF_AUTOMATIC_TICKETS_CREATED_AFTER` limits automatic work to Tickets created at or after that Unix time. It also turns off all scheduled measure sources. Direct owner messages still work.

**Warning:** these settings do not quiet copied recovery records or queued notices. Clear both in the copied database before the first trial start.
