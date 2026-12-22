# Worker steps

A Worker step is one prompt that asks a Ticket's Worker to fill the current stage, or to revise a proposal that was sent back. The job is narrow: notice that a Ticket is ready, start its queued attempt, and send that prompt into the Ticket's conversation. It does not watch the turn, decide the proposal, or advance the stage. See [Ticket lifecycle](tickets.md#how-a-stage-advances).

## What it is made of

- **The readiness decision.** A read-only check of one Ticket that answers whether a step may start now, or names the reason it may not.
- **The Step Attempt.** One try at one stage. It is queued, active, waiting, errored or closed. A Ticket has at most one open attempt.
- **The mover.** A background pass that finds ready Tickets, starts their queued attempts and sends the openers. See [Needs and the mover](needs.md).

```
 change signal or timer
          │
          ▼
 readiness ──no──► skip
          │yes
 one guarded write: queued attempt becomes active
          │
          ▼
 send the opener ──► delivery fate decides the attempt
```

A Ticket that is backlogged, blocked, at its last stage, errored, holding a parked proposal, on an absent [machine](executor.md) or set to a disabled [model](usage.md) does not start. Automatic starts pass through launch admission, which paces each machine.

When delivery of an opener is uncertain, the attempt becomes errored, and a restart of the Worker is the explicit repair. The restart first proves that the old Worker stopped.

When a turn is interrupted, for example by a deploy or a crash, a resume attempt queues for the same stage. It asks the Worker to inspect the work before it repeats an external action. Repeated interruptions error the attempt and alert the Ticket's supervisor.

## Code

- `server/runtime/worker_step_readiness.ts`: the readiness decision.
- `server/runtime/worker_step_start.ts`: one step's start.
- `server/needs/mover.ts`: the mover, which starts each ready step and stops turns.
- `server/runtime/worker_memory.ts`: the message ids and checks for memory-loss notices.
- `server/tickets/data/step_attempts.ts`: the only writer of Step Attempts.
- `server/runtime/conversation_start.ts`: starting the conversation and sending.
