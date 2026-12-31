# Historical attention

Historical attention shows where the owner spent recorded attention between two dates. Chief uses it to compare Projects before discussing another commitment. It does not report what is waiting now, and it does not forecast capacity. [Review](review.md) and [Notifications](notifications.md) cover what is waiting on the owner now.

## What it counts

For a date range, Regular Staff groups these by Project, Manager or Ticket, and can narrow the answer to one of them or to Chief:

- prompts the owner sent;
- the owner's explicit approvals;
- the elapsed time that Tickets waited at an open gate.

It compares each figure with the preceding period of equal length.

These figures are not an estimate of the owner's time. Regular Staff sees messages and decisions, not reading time or work outside it. A gate wait is a delay, not hours of attention. Older history can lack approvals, gates or senders, so a missing figure does not mean zero.

## Where it comes from and goes

Approval events and gate intervals are written when they happen. Messages come from conversation events.

The calculator keeps the earliest occurrence of each message across the full history before applying the scope and dates. It groups events and overlapping gate intervals once for both periods, so each row reads only its own records.

Read it with `panels attention summary` or `GET /api/attention/summary`. No screen reads it directly. `panels attention setup-collection` also retains the daily figures as [measures](measures.md), so a page chart can show them.

## Code

`server/attention/`: history capture, the calculator in `logic/`, the CLI and the collection setup.
