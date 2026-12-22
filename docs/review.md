# Review

Review shows everything that waits on the owner, oldest first. It works in the browser, the desktop app and the iPhone app, and agents read the same queue with `panels review`.

## What it holds

- Proposals that need the User's review. See [Ticket lifecycle](tickets.md).
- Unread messages to the owner from a Ticket, a Manager or the Chief.
- Open questions, permission requests and [key requests](credentials.md).

The server derives the queue from these records and does not store it. The browser and desktop app show one card for each Ticket. The iPhone app splits a Ticket into separate cards. See [Review on iOS](../ios/Review.md) for its differences.

## Skipped cards

The server keeps one skipped list for the owner, so a skip on one device applies on every device. A skipped card comes back only when it has a new proposal, message or request. "Review new" and "Review skipped" each start a pass through one kind.

## Replies and decisions

Decisions, replies, read marks and answers use the same commands as their own pages. A [conversation](conversations.md) receives the reply or the decision note.

[Notifications](notifications.md) are a separate path that tells the owner about new items.

## Code

- `server/navigation/`: Review membership (`views/review.ts`), card order (`logic/review_cards.ts`) and the queue read (`views/review_cards.ts`).
- `server/review_skips/`: the skipped list.
- `web/src/routes/ReviewRoute.svelte`, `web/src/components/Review*.svelte` and `web/src/lib/review/`: the pass, its cards and its moves.
- `ios/Panels/Features/Review/`: the native pass.
