# Projects

A Project is a named catalog entry that classifies work. Tickets, Managers and measures use it to say what they belong to. It has a name, a summary and an optional Git repository URL and default branch. `panels project` and `/api/projects` read and write the catalog.

## How work is classified

Managers and standalone Tickets each store a Project. A Ticket under a Manager takes the Project of that Manager.

## What the folder and repository do

Each new Ticket in a Project with a repository URL gets its own checkout. A Ticket can name a starting branch. Otherwise Regular Staff uses the Project default branch, or the remote HEAD. The starting branch is also the default pull request target. A Ticket without one gets a plain workspace folder.

A missing checkout is restored from a saved commit or from the Ticket branch on origin. If neither exists, the Worker gets a fresh copy and a notice to check the work against the artifacts.

The optional folder path on a Project is a stored note. The system does not create or manage it.

## Code

- `server/projects/`: the catalog.
- `server/ticket_workspaces/filesystem/preparation.ts`: workspace preparation.
- `server/runtime/conversation_start.ts`: conversation start.
