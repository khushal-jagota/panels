# Projects

A Project is a named catalog entry that classifies work. Tickets, Managers and measures use it to say what they belong to. It has a name, a summary and an optional Git repository URL and default branch. `panels project` and `/api/projects` read and write the catalog.

## How work is classified

Each Ticket stores its own Project, or none. A new Ticket takes the Project of its Manager and cannot name another. If the Manager has none, the Ticket can name any Project.

A Ticket keeps its Project when its Worker has started, because its checkout holds that code. After the start, an edit can only choose a Project with the same repository.

A Ticket that still waits follows its Manager while both have the same Project, or both have none:

- When the Manager changes to another Project, the Ticket changes too.
- When the Ticket moves to a Manager with a Project, it takes that Project. The Boss counts as a Manager without one.
- When the Manager loses its Project, or the Ticket moves to a Manager without one or to The Boss, the Ticket keeps its Project.

A scheduled Ticket is a new Ticket at each run, so it starts with the Project that the Manager has then.

The iPhone app cannot read a Manager with an empty Project, so the home sends it empty text (`server/ios_compatibility/manager_projects.ts`).

## What the folder and repository do

Each new Ticket in a Project with a repository URL gets its own checkout. A Ticket can name a starting branch. Otherwise Regular Staff uses the Project default branch, or the remote HEAD. The starting branch is also the default pull request target. A Ticket without one gets a plain workspace folder.

A missing checkout is restored from a saved commit or from the Ticket branch on origin. If neither exists, the Worker gets a fresh copy and a notice to check the work against the artifacts.

The optional folder path on a Project is a stored note. The system does not create or manage it.

## Code

- `server/projects/`: the catalog.
- `server/ticket_workspaces/filesystem/preparation.ts`: workspace preparation.
- `server/runtime/conversation_start.ts`: conversation start.
