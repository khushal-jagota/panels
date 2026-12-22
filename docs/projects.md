# Projects

A Project is a named catalog entry that classifies work and points at a folder. Projects exist so Tickets, Managers, and measures can say what they belong to, and so agents start work in the right place. A new install starts with an empty catalog, and the owner adds the first Project.

## What it is made of

A stable id, a display name, a summary, an optional folder on disk, and an optional Git repository URL and default branch. The summary is context for people and agents: what the Project is and which paths matter. Regular Staff stores the folder but does not create it or manage its contents. The catalog has no delete and no archive. It grows by create and changes by edit.

## How work is classified

Managers and standalone Tickets each store a Project. A standalone Ticket made without one has none. A Ticket under a Manager takes its effective Project from that Manager. Moving a Manager moves its children. Measure sources are scoped to a Project too. A source's datasets must match its Project.

## What the folder and repository do

When the owner adds or changes a repository URL, the home executor can begin filling a missing Git mirror before any Ticket starts. It attempts one local file or plain HTTPS repository at a time. HTTPS preparation can contact the server early and skips Git credential helpers. SSH and joined machines wait for a Ticket.

Each new Ticket refreshes the repository and gets an independent checkout even if the early fetch failed or never ran. A Ticket can name a starting branch. Otherwise Regular Staff uses the Project default branch, or the remote HEAD if none is set. The starting branch is also the default pull request target unless the Ticket explicitly names another target. A change does not switch an existing checkout. A Project without a repository URL gets a plain Ticket workspace folder. Neither the home nor remote machines inspect local folders to discover a repository.

When a checkout is gone, the machine uses the branch and commit from [cleanup](environments.md#ticket-scratch) or a new machine move. Otherwise it looks for the Ticket branch on origin. If that branch disappeared, it can still recover the commit from a previous move. Older linked checkouts use their original local repository while it exists.

With no branch or saved commit to recover, the machine creates a fresh copy from the Ticket starting branch or Project default. The Worker receives a notice to check the work against the artifacts, even if the agent starts the first turn. The chat and any retained artifacts stay in place.

The optional folder on disk is a stored note. No system reads it. The summary does not enter a prompt by itself. An agent that wants it reads the Project.

## Code from GitHub

A person can connect GitHub on each machine and choose code from a list. Each chosen repository becomes a Project with its address and main branch, unless a Project has it already. The choice does not limit anyone: agents run in the same account, so they can use the sign-in for every repository that the person can reach.

GitHub's own tool, `gh`, does the sign-in and keeps it: in the system's password store, or in a file that only the account can read. Regular Staff stores no part of it, and no log, message or page shows it. It asks for the rights that `gh auth login` asks for in a terminal when Git uses its sign-in, so staff can also change GitHub's automation files. A machine where `gh` is signed in already counts as connected.

Git keeps a sign-in of its own if GitHub still accepts it. Otherwise Git takes the one of `gh`. Regular Staff checks this when a person connects, when it reads the list, and when GitHub refuses a copy. Sign-out ends the sign-in at GitHub, also for the person's own terminal on that machine. Git then goes back to what it used before. Copilot does not see this sign-in.

If a machine cannot get the code, the Ticket names the reason and the machine: Git is missing, GitHub is not connected, Git uses an account that cannot open the code, or the account has no access. Public code needs no sign-in for a copy, so a wrong account shows only when the Worker pushes. See [Worker steps](worker-steps.md).

## Where it shows up

Ticket and Manager editors use the Project catalog. Charts split by `project` or `project_id` match exact ids to Project names. Other codes keep their dataset label or code. Each chart uses the shared series palette in order. A press names the parts. `panels project` and `/api/projects` read and write the same catalog.

## Code

`server/projects/`. GitHub is in `server/github/`: `machine.ts` runs on each machine, and `routes.ts` on the home. Workspace preparation is in `server/ticket_workspaces/filesystem/preparation.ts`, and conversation start is in `server/runtime/conversation_start.ts`.

_Last verified: 2026-12-22._
