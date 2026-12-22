# Lifecycle

The supervisor runs the server as one replaceable child process and restarts it through a control socket. Start at `supervisor.ts`. A managed Linux service refuses a bare INT, TERM or HUP signal. Stop it through its service manager, which runs `stop_main.ts`. A foreground launch accepts ordinary signals.

## Trial on a copied database

- `PLAN_DISPATCH_ENABLED=false` disables automatic work.
- `PLAN_NOTIFICATIONS_ENABLED` controls notification delivery separately. Without it, notifications follow dispatch.
- `PLAN_AUTOMATIC_TICKETS_CREATED_AFTER` limits automatic work to Tickets created at or after that Unix time. It also turns off all scheduled measure sources. Direct owner messages still work.

**Warning:** these settings do not quiet copied recovery records or queued notices. Clear both in the copied database before the first trial start.
