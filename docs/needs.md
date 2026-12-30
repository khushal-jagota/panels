# Needs and the mover

A **need** is one thing a runner must do because of a change: send a Worker its next step, tell a Manager that a proposal waits for it, start an agent that reviews, or tell a supervisor that a Worker errored. Needs say *what* must happen. One loop, the **mover**, decides *when*, and hands each need to delivery.

## Where needs come from

Every change to a Ticket goes through the core door, `apply()`, in one SQLite transaction. After each change, one pure rule set looks at the Ticket and lists the needs it must have now. A diff compares that list with the stored rows, opens what is new and removes what no longer applies.

A notice already handed to delivery is not removed. It moves to `stopping`, and goes once delivery settles it. A step already running is the Worker's turn. A send-back without guidance or a move to Done asks the mover to interrupt the turn. A decision with a note opens a step that can steer into that turn.

The rule set derives step openers, review notices, error alerts and memory notices. A Worker that asked for a [rerun](worker-steps.md#command-stages) also gets an error alert if that run fails. Some events write their notices in the same transaction:

- a [Manager schedule](managers.md#schedules) wake or failure, to its Manager or The Boss. A newer due wake replaces an undelivered wake from the same schedule. Delivery checks again before a held message leaves the queue.
- the news or the fault of a [script that watches a service](watches.md), to the agent that owns it. Each one arrives, and a newer one replaces none;
- a [measure source](measures.md) failure, to the Manager or the Chief that is responsible for it;
- an agent's message that its record settles as discarded or refused, to its sender, once. Owner messages and Regular Staff's own notices have no such notice;
- a Ticket that moves to another Manager or the Chief, to the new one, unless it made the move. The old one is not told;
- a change of approval holder, to the previous Chief or Manager unless they made the change. The notice names the mover, the new holder, the Ticket and the stage, even before a proposal arrives;
- the first message of a new Manager from a [package](managers.md#packages). It goes alone;
- a result of the [checks of a pull request](github.md#wait-for-checks), to the agent that waits for it. A new wait takes back a result that did not go out yet;
- a Ticket that enters its final Stage, to its Manager or the Chief, unless that agent approved the final proposal.

Each need has a key for the event that caused it, so a later unrelated change does not send it again. A proposal for the owner is not a need. It appears in [Review](review.md) through [attention](attention.md).

## The mover

The mover wakes on the [change signal](live-updates.md) and on a slow timer. Outside conditions, such as a free start slot or an idle conversation, only decide when it tries again. They never create needs.

For steps, it first interrupts every turn that a change asked to stop. Then it starts each ready Ticket's queued attempt and sends its opener. See [Worker steps](worker-steps.md).

For notices, it takes every open notice for one recipient and sends them as one message, under one submission id. A Manager or the Chief hears every kind. A Ticket's Worker hears only that its own message did not arrive, that a rerun it asked for failed, or the result of checks that it waits for, and not while its Ticket is backlogged or blocked. A Done Ticket's Worker does not hear it. The [record of the message](conversations.md#how-a-send-works) settles the needs in an agent prompt in the same write. A step opener settles through that record too: it names the need's submission, and its fate goes to the attempt through `apply()`. For notices:

- delivered, or uncertain: the notices are done, so a notice that might have arrived is not sent twice;
- refused, dropped or failed before anything was sent: the notices open again and wait;
- held behind a running turn or in a Mac mailbox: they stay in flight until the record of the message settles.

A proposal that waits for [an agent](tickets.md#an-agent-as-reviewer) starts a new conversation. If that start is refused, the review moves to the Ticket's supervisor instead of a new try.

The recipient waits, not the single notice: each failure in a row makes the wait longer, up to a limit, and a new notice for that recipient joins it. Other recipients carry on. The wait ends early when something the next try depends on changes, such as the recipient's saved model, its conversation or a message that reached it. A step whose opener did not arrive waits by the same rule, one Ticket at a time.

A machine that is offline or busy is no failure. Offline notices wait briefly each time. When every start place is in use, the mover looks again shortly.

When a held message leaves the queue, delivery asks the `pre_dispatch_validate` hook, and the message goes only if every need in it is still wanted. Otherwise it is dropped, and the notices still wanted go in a fresh message. Backlog pauses notices to the current review holder. An archive pauses every notice to the Manager and to its Workers until a restore. Former-holder notices, completion notices and error alerts can still go out.

## Code

- `server/needs/logic/derive.ts`: the rule set.
- `server/needs/data.ts`: the diff, the notice writers, and every change to a need.
- `server/needs/mover.ts`: the mover.
- `server/tickets/core/apply.ts`: the observer that runs the diff after each change.
