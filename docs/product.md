# The product

Regular Staff is a workspace for owners who direct agents. The owner gives work, answers questions and approves results from a browser or an app.

## Who is in it

- **Owner**, the person who directs the workspace.
- **Chief**, the top-level agent. It creates and routes work.
- **Managers**, agents that each hold one direction and the Tickets that serve it. See [Managers and Chief](managers.md).
- **Workers**, one agent per Ticket, doing that Ticket's work.

Every agent is a [conversation](conversations.md) that runs a coding agent such as Codex or Claude Code, under the logins already on the machine. [Who may act](authority.md) says who can act on what.

## A piece of work

A [Ticket](tickets.md) is one piece of work for one Worker. It moves through the stages of its [Worker type](worker-types.md). When the Ticket is ready, the [worker-step loop](worker-steps.md) sends the Worker a prompt. The Worker files a proposal for the current stage. The proposal settles, or it waits for the Reviewer of that stage. [Review](review.md) is the queue of what needs the owner.

## Where it runs

One home holds the SQLite database, the server and the loops that start work. The home runs on Linux x86_64 or Apple Silicon. An [extra machine](executor.md) can run a Ticket while the home keeps the record.

The browser is the main surface. The `panels` command reaches the same records over HTTP, for the owner and the agents.

## Code

- `server/`: the TypeScript server, grouped by system. `server/main.ts` starts it.
- `web/`: the browser app.
- `server/cli/`: the `panels` command.
