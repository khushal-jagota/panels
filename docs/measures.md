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
- **Credentials.** Named API keys that scripts look up by name ([Credentials](credentials.md)).

A missing value stays missing. It never becomes zero.

## Scripts are trusted

A source runs as a JavaScript module in its own Node child process. It is not a sandbox: the script has files and network access. Naming credentials by key keeps secrets out of the code, but it is not a security boundary.

## Commands

Agents use `panels measure`, `panels dataset`, `panels measure-source` and `panels credential` ([CLI](cli.md)). Run the `schema` subcommand before a write. `panels measure-source runtime` shows what a script can call.

## Code

- `server/measures/`: definitions, formulas, coverage and manual writes.
- `server/measure_sources/`: sources, the script runtime, scheduling and failure notices.
- `server/datasets/` and `server/credentials/`.
