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

The server answers every request on one event loop, so work there holds up every request. Database work runs on that loop too, so a long read or write delays every screen and agent. Each read therefore takes only the rows that it needs: a Ticket list finds its Tickets in a small index, and a search finds them in a text index. Only a very short or very long search, or a request for all Tickets in full, reads the text of every Ticket.

Three reader threads read beside the main loop. Each has a read-only connection and runs one read at a time, so more callers wait in line and use no more memory. One opens conversations and loads their older pages. One handles short Ticket lists and single Tickets. The third looks up linked files for chat and file dimensions for HEAD requests. It keeps an attachment index per conversation and returns only the requested hints. The main loop keeps the last 1,024 recorded media hints so repeated links skip the queue. If the reader fails, chat uses the file type on disk and retries the lookup on the next update. If both reader settings are off, the main loop handles these lookups. The same reader handles searches, schedule lists, idle checks, full lists, the database part of a full Manager workspace and the Ticket list keys in `GET /api/resource-versions`. The iPhone checks all the pages it has open in one batch. The main loop checks access and answers the other keys. The reader fills in the list versions in one transaction and returns the answers in request order with the server epoch. A save can land between the two parts. Each version describes its own resource. A full Manager workspace reads its Tickets and their attention together. The main loop checks access and requests the file list. The Manager page document, sidebar and Review stay on the main loop.

When a conversation opens, the main loop first notes the text that still streams, because only its memory has it. The reader then reads the saved events and says up to which event it got. The open conversation listens from before that read, so an event that lands meanwhile follows as an update. These updates stay on the main loop. With both reader settings off, the main loop opens conversations too.

Each read starts after its request, so it sees every write that ended before it. If a reader dies, only its own read fails, and the next one starts a new reader. A write waits for no reader. When the database log gets large, all readers pause for a moment so that it can start again. A read that still waits is dropped if its caller left. When the server stops, it is refused with words that tell the caller to try again. After a restart, setting `read_threads_lists` to false returns `GET /api/tickets` to the main loop. Setting `read_threads_versions` to false does the same for version checks and full Manager workspaces.

A few long calculations over history, such as [Historical attention](attention.md), read on a thread of their own.

The browser is the main surface. The `panels` command reaches the same records over HTTP, for the owner and the agents.

## Code

- `server/`: the TypeScript server, grouped by system. `server/main.ts` starts it.
- `web/`: the browser app.
- `server/cli/`: the `panels` command.
