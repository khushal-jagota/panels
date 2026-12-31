# Measures

A measure is a dated number that belongs to a Project, such as monthly revenue or hours logged. Charts on [Chief and Manager pages](managers.md) read one shared, retained set of these numbers, and reads never reach a provider. There is no measures screen.

## The parts

```
 source script ───────────────► taken ─────┐
 formula over other measures ─► assembled ─┼─► retained dated values ─► page charts
 direct entry ────────────────► manual ────┘
```

- **Measures.** A name, unit, Project and timezone.
- **Sources.** A saved JavaScript script that collects values, on a schedule or on request. A source belongs to the Chief, a Manager or a Ticket ([Authority](authority.md)).
- **Datasets.** A table that a source owns, with rows by date, for breakdowns such as events by team.
- **Connections.** Scripts use the services that the User connected, under the permissions of each account, and look up saved keys by name ([Connections](connections.md)).

In Settings, Schedules, the User can change the daily time or pause future chart updates. The chart keeps its home time zone, saved values and script permissions. A time change checks the current source revision. Only the User or The Boss can undo a User pause. A collection in progress keeps its normal completion and recovery rules. The latest result in Schedules covers scheduled runs. A chart script cannot wake an agent or start a Worker.

For daily work counts, a source can fetch `GET /api/work-activity` with [a dedicated credential](authority.md#reads-and-requests). If a Worker starts one or more work turns on a UTC day, its Ticket counts once for that day. Agent runs count every work turn that a Worker, Manager or the Chief starts. A batch of prompts counts once. Extra instructions during a turn and automatic compaction add no runs. The same read counts Tickets created and Tickets finished on each day. A reopened Ticket counts as finished on the day of its last Done, and a deleted Ticket leaves both counts.

Agent activity and work counts use retained conversations across the home’s machines. Both reads report gaps in history and credit past work to the [current Project](projects.md#how-work-is-classified). The script decides which rows to retain.

A missing value stays missing. It never becomes zero.

If a chart script needs the User, because a service is signed out or the permissions stop it, the Manager or The Boss behind the source hears one time what the User must do, and that the script is fine. A run that meets the pause of an update starts again after it if it only read until then, so a daily run collects on the same day. If it did another thing in a service, or if the server stopped during the run, it ends as interrupted and does not start again by itself, because nothing may change two times. The home sees only the calls to connected services, not what a script sends with a saved key. Its agent hears that, and looks in the service first.

## Scripts are trusted

Khushal chose trusted scripts and simple secrets over a sandbox. A source runs as a JavaScript module in its own Node child process. It is not a sandbox: the script has files and network access. Naming credentials by key keeps secrets out of the code, but it is not a security boundary.

## Commands

Agents use `panels measure`, `panels dataset`, `panels measure-source` and `panels credential` ([CLI](cli.md)). Run the `schema` subcommand before a write. `panels measure-source runtime` shows what a script can call.

## Code

- `server/measures/`: definitions, formulas, coverage and manual writes.
- `server/measure_sources/`: sources, the helpers of a chart script, scheduling and failure notices.
- `server/script_runner/`: runs one script in its own process, with limits. The caller brings the helpers.
- `server/datasets/` and `server/connections/`.
