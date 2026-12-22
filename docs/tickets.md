# Ticket lifecycle

A Ticket is one piece of work small enough to hand to a single AI Worker. It is the unit Regular Staff can stage, pause, approve, and come back to. Its lifecycle answers one question: how far may this Worker go before a person has to look?

## What a Ticket is made of

- **Its own workflow.** The Ticket holds its ordered stages, result fields, ownership, and guidance. Creation copies a [preset](worker-types.md) or accepts a custom workflow.
- **Stage text.** Each stage before Done has one blank. Filling it, and having that fill settle, moves the Ticket one stage forward. Brief holds the original ask and its boundaries.
- **A Reviewer for each unfinished stage.** None accepts the proposal automatically.
- **An assignment** to Chief or one ordinary Manager.
- **A conversation**, the Worker's only input. See [Conversations](conversations.md).
- **A launch setup** (backend, model, and reasoning) and **a machine**.
- **Blockers**, other Tickets that must be Done before this one may start a step.
- **A recap**, the Worker's short status for a person, and **artifacts**, the files the work produced.

## How a stage advances

```text
Worker files a proposal for the current stage
                    │
             proposal resolver
                 stage Reviewer
                  │         │
             auto-settle   review
                  │         │
                  next stage
```

After creation, only the Ticket's Worker files proposals. Every stage, including a collaborative one, settles through a proposal. A conversation reply never decides it. The browser, iPhone and CLI approve or send back a proposal with `decide`.

A Worker can also create a Ticket. It must supply a written Brief and request its review, and the new Worker cannot start until the Reviewer decides that Brief.

## The core door

Every change to a Ticket goes through `apply()` in one SQLite transaction. The writers behind it live in `server/tickets/data/`. After each write, `apply()` hands a change list to observers in the same transaction. They keep [needs](needs.md), attention, navigation, history and artifact links current.

## Reviewers and assignment

The assignment identifies the Manager or The Boss responsible for the Ticket. The first stage with a Reviewer from the current stage onward gives the next review. Paired stages still require User participation, even with None.

Only a pending proposal requests review. The User sees it in [Review](review.md). The Manager or The Boss receives a request in the conversation. A transfer keeps the proposal. See [Who may act](authority.md).

## How status is read

The server derives status from the open Step Attempt (one try at a stage, see [Worker steps](worker-steps.md)), proposals and blockers. It does not store it on the Ticket, though the navigation index keeps a copy for lists. `server/tickets/logic/status_presentation.ts` decides where each Ticket stands for every screen and the [command line](cli.md). The API says `agent_owned` for what the screens call **Staff owned**.

An errored attempt stops automatic progress. Restart the Worker for explicit repair. A restart stops the Ticket's conversation and starts a fresh one. The old one stays readable with `panels ticket history --previous`. If Regular Staff cannot confirm that the old Worker ended, no replacement starts. Use Recheck Worker cleanup before another restart.

## Backlog and delete

Backlog pauses the next automatic Worker step. The stage, proposal, conversation and artifacts stay, and a turn already running keeps running. After work stops, the machine can clear the [private build cache](environments.md#ticket-scratch).

The owner, the Chief and the Ticket's Manager can delete a Ticket. Deletion permanently removes the Ticket and its proposals. The [next safe cleanup](environments.md#ticket-scratch) clears its folder except for logs, including artifacts and unpublished work, without the seven-day wait. Conversation history and code on the remote survive.

## Where the Worker runs

The destination defaults to the home. The User, The Boss or the current Manager can move a Ticket to another registered machine. The source must prove that the old agent stopped and that repository work is clean, with every commit already on origin. A fresh conversation starts there from the same Ticket record, branch and source revision. Private agent memory does not transfer. See [Extra machines](executor.md).

A Ticket can name a remote starting branch for a new checkout. That branch is the default pull request target unless the Ticket names another. Existing checkouts do not switch when the choice changes.

## Code

- `server/tickets/core/apply.ts`: the door. `server/tickets/core/decide.ts`: the decide command.
- `server/tickets/data/`: the writers and the Ticket reads.
- `server/tickets/logic/rules/`: stage order, review choices, the proposal resolver, blockers, proposal checks, workflow validity and turn rules.
- `web/src/routes/TicketRoute.svelte` and `web/src/components/WorkerProposalCard.svelte`: the Ticket page and its gate.
