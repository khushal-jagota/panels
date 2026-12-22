# Worker types

A Worker type is a way of paying attention. Coding, research, debugging, and designing a flow do not want the same stages or the same moments of human judgment. A type supplies a reusable preset. Each new Ticket owns the stages it copies from that preset. Custom work can define its own stages without a new type.

## What a type declares

- **The ladder.** A preset starts with Brief. The shipped types end with Consequences, then Done. Consequences covers the merge, follow-up Tickets, records and a report. Deployment stays a separate User action.
- **Stage ownership.** A Worker stage is the Worker's to draft. On a **Paired** stage, the Worker opens the discussion once, and the User and Worker continue until they share enough context for a proposal. The [Reviewer choice](tickets.md), not ownership, decides whether a proposal waits.
- **A specialist skill**, the instructions this kind of Worker reads on top of the shared Worker skill. See [Skills](skills.md).
- **Launch defaults**: the backend, model, and reasoning a new Ticket copies as its starting setup.

## Changing a type

The database rows are the registry. The shipped file seeds an empty table only, so an edit to it does not change an existing install. Change a type in Settings or with the [`worker-type` command](cli.md).

A preset edit changes future Tickets. Existing Tickets keep their own stages and guidance. Removing a type stops new Tickets of it.

The New worker type is how new types are made. Changes to an existing type go to the Chief.

## Code

- `server/worker_types/`: workflow definitions, preset registry, guidance assembly, and storage.
- `server/worker_types/shipped_worker_types.json`: the shipped types, read by `server/worker_types/shipped.ts`.
- `web/src/components/settings/WorkerSettings.svelte`: Settings → Workers, the types and their defaults.
