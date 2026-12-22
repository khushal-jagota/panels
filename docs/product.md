# The product

Regular Staff is a workspace for owners who direct agents. The owner gives work, answers questions, and approves results from a browser or an app. Priorities, conversations, plans, and approvals are available in one place. The installation and its command still carry the old name, Regular Staff.

## Who is in it

- **Owner**, the person who directs the workspace. The owner stands above everything.
- **Chief**, the top-level agent. It also stands above everything, and creates and routes work.
- **Managers**, agents that each hold one direction and the Tickets that serve it. See [Managers and Chief](managers.md).
- **Workers**, one agent per Ticket, doing that Ticket's work.

Every agent is a [conversation](conversations.md) running Codex, Claude Code or Antigravity. What may act on what is one rule: you may act on anything strictly below you. See [Who may act](authority.md).

## A piece of work, from first thought to done

```text
Ticket under Chief or a Manager
      │
      ├─ Brief, then the stages of its Worker type
      ├─ the Worker proposes the text of each stage
      │     Reviewer None → it settles and advances
      │     Reviewer assigned → it waits for review
      ├─ the Worker's only input is its conversation
      └─ Done

Review shows what waits on the owner.
Waits addressed to Chief or a Manager arrive in that agent's conversation.
```

A possibility that is not yet work is a note the Chief keeps in its home folder. Regular Staff does not store it. A [Ticket](tickets.md) is the committed unit: one piece of work for one Worker, with a ladder of stages that its [Worker type](worker-types.md) declares. People, Chief, and Managers create Tickets.

When a Ticket is ready, the [worker-step loop](worker-steps.md) sends the Worker one prompt and stops watching. The Worker answers by filing a proposal for the current stage. The stage Reviewer determines whether that proposal needs review. [Review](review.md) is the queue of proposals and messages that need the User. Approval of the last stage moves the Ticket to Done. The User installs releases. Done ends the ladder.

## Where it runs

One home holds the SQLite database, the server, and the loops that start work. The home runs on Linux x86_64 or Apple Silicon. Agents use the provider logins on the machine where they run. An extra machine can run a Ticket while the home keeps the record. See [Extra machines](executor.md).

The server answers every request on one event loop, so work there holds up every request. Database work runs on that loop too, so a long read or write delays every screen and agent. Each read therefore takes only the rows that it needs: a Ticket list finds its Tickets in a small index, and a search finds them in a text index. Only a very short or very long search, or a request for all Tickets in full, reads the text of every Ticket.

One route left the loop first: `GET /api/tickets`. It serves the lists and searches of the `panels` command, every Ticket search, and a read of one Ticket in full. The lists that a screen keeps current, on a Manager page, in the sidebar, in Review and on the iPhone, still read on the loop. Two reader threads answer the route, each with a read-only connection. One takes only searches and full lists, one after another, so a search never takes the place of a short list. Each read starts after its request, so it sees every write that ended before it. If a reader dies, only its own read fails, and the next one starts a new reader. A write waits for no reader. When the database log gets large, the readers pause for a moment so that it can start again. A read that still waits is dropped if its caller left. When the server stops, it is refused with words that tell the caller to try again. The setting `read_threads_lists` sends the route back to the loop after a restart.

A few long calculations over history, such as [Historical attention](attention.md), read on a thread of their own.

The browser is the main surface: the Workspace with Chief, Managers, and Tickets; Review; and Settings. The `panels` command reaches the same records over HTTP, for the owner and the agents. [Notifications](notifications.md) report new items that need the owner.

## Decisions that shape it

- **A Ticket can request several reviews.** Set a Reviewer on each stage that needs a decision. See [Ticket lifecycle](tickets.md).
- **Gates are workflow, not a sandbox.** They govern the work record. They do not confine an agent's process, files, network, or credentials.
- **Regular Staff uses existing subscriptions.** It runs the agents' own command-line tools under the logins already on the machine. It does not replace them.

The cross-cutting rules are listed in [Decisions that must stay put](invariants.md).

## Code

- `server/`: the TypeScript server, grouped by system (`tickets/`, `managers/`, `runtime/`, `conversation/`, and others). `server/main.ts` starts it.
- `web/`: the browser app.
- `server/cli/`: the `panels` command.

_Last verified: 2026-11-22._
