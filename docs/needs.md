# Needs and the mover

A **need** is one thing a runner must do because of a change: send a Worker its next step, tell a Manager that a proposal waits for it, or tell a supervisor that a Worker errored. Needs say *what* must happen. One loop, the **mover**, decides *when*, and hands each need to delivery.

## Where needs come from

Every change to a Ticket goes through the core door, `apply()`, in one SQLite transaction. After each change, one pure rule set looks at the Ticket and lists the needs it must have now. A diff compares that list with the stored rows, opens what is new and removes what no longer applies.

The rule set derives step openers, review notices, error alerts and memory notices. Some events, such as a [measure source](measures.md) failure or a Ticket that moves to another Manager, write their notices directly in the same transaction.

Each need has a key for the event that caused it, so a later unrelated change does not send it again. A proposal for the owner is not a need. It appears in [Review](review.md) through [attention](attention.md).

## The mover

The mover wakes on the [change signal](live-updates.md) and on a slow timer. Outside conditions, such as a free start slot or an idle conversation, only decide when it tries again. They never create needs.

For steps, it first interrupts every turn that a change asked to stop. Then it starts each ready Ticket's queued attempt and sends its opener. See [Worker steps](worker-steps.md).

For notices, it sends all open notices for one recipient as one message. The [recipient ledger](conversations.md) is the one record of what reached a conversation. A notice that was delivered, or might have been, is done. A refused or dropped notice opens again.

## Code

- `server/needs/logic/derive.ts`: the rule set.
- `server/needs/data.ts`: the diff, the notice writers, and every change to a need.
- `server/needs/mover.ts`: the mover.
- `server/tickets/core/apply.ts`: the observer that runs the diff after each change.
