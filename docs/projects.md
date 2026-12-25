# Projects

A Project is a named catalog entry that classifies work. Tickets, Managers and measures use it to say what they belong to. It has a name, a summary and any number of Git repositories. `panels project` and `/api/projects` read and write the catalog.

## Repositories of a Project

Each repository is a row in `project_repositories` with its address, its default branch and its use:

- `main`: the first repository. It is in every Ticket. A Project has one, and it can be removed only when no other repository is left.
- `every_ticket`: each new Ticket gets it too.
- `when_needed`: only a Ticket that asks for it gets it.

`panels project repository` adds, changes and removes them. Its name is the last part of the address, and it gets a number when the Project or the Ticket folder has that name already. `repository_url` and `default_branch` in the API and in `panels project set` are the ones of the main repository.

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

## Code from GitHub

In Settings, under GitHub, a person can connect each machine and choose code from a list. Each chosen repository becomes a Project, unless one has it already. The choice does not limit anyone. Agents run in the same account, so they can use the sign-in for every repository that the person can reach, also to change GitHub's automation files.

GitHub's own tool, `gh`, does the sign-in and keeps it on the machine. If it is missing, the sign-in [installs it](conversations.md#install-an-agent) first, as it does for an agent, and Workers find that copy too. Regular Staff stores no part of it. A machine where `gh` is signed in already counts as connected. Git keeps a sign-in of its own if GitHub still accepts it, and otherwise takes the one of `gh`. Sign-out ends the sign-in at GitHub, also for the person's terminal on that machine, and Git goes back to what it used before. Copilot does not see this sign-in.

If a machine cannot get the code, the Ticket names the cause and the machine. Public code needs no sign-in for a copy, so a wrong account shows only when the Worker pushes.

## Code

- `server/projects/`: the catalog.
- `server/github/`: `machine.ts` runs on each machine, `routes.ts` on the home.
- `server/ticket_workspaces/filesystem/preparation.ts`: workspace preparation.
- `server/runtime/conversation_start.ts`: conversation start.
