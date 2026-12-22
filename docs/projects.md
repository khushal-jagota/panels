# Projects

A Project is a named catalog entry that classifies work. Tickets, Managers and measures use it to say what they belong to. It has a name, a summary and an optional Git repository URL and default branch. `panels project` and `/api/projects` read and write the catalog.

## How work is classified

Managers and standalone Tickets each store a Project. A Ticket under a Manager takes the Project of that Manager.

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
