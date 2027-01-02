# Review

Review shows everything that waits on the owner. Each person has one page: a Worker, a Manager or The Boss. The page that waits longest is first. The Boss can [put pages first](#the-order-that-the-boss-sets).

## What it holds

- **Needs your review.** Only the current proposal and its Reviewer determine where it appears. The User, The Boss and the current Manager can decide it. A proposal that waits for [an agent](tickets.md#an-agent-as-reviewer) is not here. See [Ticket lifecycle](tickets.md).
- **Unread messages to the owner** from a Ticket’s current conversation, a Manager, or Chief.
- **Asks for the owner.** Anyone above the work can answer a question or permission request. Both end with the turn. A [key request](connections.md#saved-keys) can outlast it.
- **The first text on how to work with the owner.** See [below](#the-first-text-on-how-to-work-with-the-owner).
- **The claims of the night**, if the owner turned them on. See [below](#the-claims-of-the-night).

Review uses the same current conversation as replies. After a Worker restart, reset or machine move, old messages and asks stay in **Earlier conversations**, read-only. Only the original conversation can receive a key request’s outcome. The new Worker must ask again if needed. Proposals stay with the Ticket.

Everything from one person stands on the page of that person. All waiting messages of one conversation stand on one card, in order, with one reply box and one Mark read. Each proposal, question, permission, sign-in and key request is a card of its own. The oldest card is on top, so the reason stands above the button. There is one rule for all kinds: `cards` of an entry in the queue holds them, with one entry for each message, so a new kind of thing gets its card on the right page when the server adds it there.

The sidebar, the badge, `staff review` and the counts in Review count pages, new and skipped, and a page is as old as its oldest card. The Lock Screen of the iPhone still counts each kind of thing on a page. For the native page, see [What the iPhone app gets](#what-the-iphone-app-gets).

The [Ticket rules](tickets.md) decide what qualifies. Done, backlogged and archived Tickets contribute nothing. A block holds proposals and unread messages out of Review and its count. Open questions, permission requests and key requests stay. When the last blocker clears, only undecided proposals and still-unread messages return. A [settled Manager](managers.md) hides its own messages and requests, and the proposals, messages and requests of its Tickets. Nothing is decided. What still waits returns when the Manager is reopened or the Ticket moves to a live Manager or to The Boss.

## How it works

One server read supplies the queue to all devices and the command line. The navigation index identifies what waits and when. The server applies the owner's skips and counts new and skipped cards. The usual revision check keeps each screen current.

The browser applies decisions, read marks and skips from the outbox to that queue for both the cards and the summary. After an answer or a confirmed change to a proposal, the browser reads the queue again.

In the browser and the desktop app, Review is one page that remembers its place. The sidebar Review button always opens the summary. A swipe, Back or Forward opens the card where the User left it, in the same pass and at the same scroll position. Back from Review leaves it in one step, because cards are not pages of their own. If the owner finished the card on its own page, or it left the queue, Review shows the next card in the pass, or the summary when none is left. The place lasts as long as the window, so after a reload or a restart Review opens on the summary. An open file is a step of its own: Back closes it to the card at the same scroll position, and Forward opens it again while the card waits. `web/src/lib/review/returnPlace.ts` holds the place.

A message that was only read on its own page counts as read, and leaves the queue and the badge. If the owner then returns, the card still shows it, with any newer message, until the owner skips it, replies or marks it read. A reply finishes it on any device, and so does the end or the backlog of its Ticket. The server answers that in `/api/review/unanswered-messages`, because the queue no longer holds the message. The big count on the card still includes this card.

The app holds the queue before the press, so Review opens without a wait. After the sidebar and the first page have read, `web/src/components/ReviewAhead.svelte` reads the queue, and what the first new card and the card that the owner left show. The usual revision check keeps them current. A changed count in the sidebar makes the queue read at once. The start of a pass uses this queue, and reads it first only while it is out of date or already reads again. If a decision from another device has not arrived yet, the card can still show for a moment. The server refuses a second decision on it.

The first visit opens on the summary. Review new and Review skipped each start a pass. The current card stays until the owner acts, also if it leaves the queue. Review then chooses the first page left in that pass: the pages that The Boss placed, and then the oldest. The summary stays until the owner starts another pass.

In the browser and desktop app, the top line shows **Refresh** only while the open queue is out of date. That is when another device skipped the open card, which stays on screen, when the last read of the queue or of the open proposal failed, when the queue is unavailable, or when the server has not answered a check or a read for two seconds, for example after sleep. Refresh reads the queue in place. A previous Skip selects which pages open in a pass. Once a page opens, every card that still waits keeps the page open, including a card skipped earlier. After an action, Review brings the next open card into view if it is outside the window. A visible card stays still. Skip still leaves the page.

In the browser and desktop app, Skip and the three dots stay together at the right of every card’s top line. The dots open the actions from the Ticket, Manager or Chief page. On narrow panels, the pass switch and then Open move into that menu. Delete asks for confirmation. After deletion or backlog, Review advances to the next card or the summary.

**What the owner reads stays where it is until they act in this window.** The page has one list of parts, in `web/src/lib/review/arrivals.ts`. The queue can only add a part to it or mark one as ended. Only an act of the owner takes a part away, except a proposal that ended before its text loaded. The change to the next card follows this list too.

| What happens in the background | What the card shows |
|---|---|
| The proposal is filed again | The old version stays, with **Go to the new version**. The new version is below, with its own buttons. |
| The proposal is decided or goes to another Reviewer, a message is read, or a question ends | The part stays, with a line that says what happened. Its button is **Next card**, or **Close** if another part still waits. |
| The proposal ends before its text loaded | The proposal goes, because it has nothing to read. The other parts stay. With no other part, the next card comes. |
| A read fails, or the queue is unavailable | The text stays, and the top line shows **Refresh**. |

A note under an old version stays in its box, and no key decides that version. When the old version goes, the words and files move to the new version, unless the owner already decided the new one. The count drops at once. What ended while the owner was on another page is not there on the way back. A device that was removed clears its screen at once.

HTML in a proposal can scroll and take the focus, but only in itself until a person presses in it (`assets/htmlStaysStill.js`). A frame that the HTML itself holds can still scroll the page, because no script of Panels runs in there.

The top of every page holds a title and the recap below it, once, above all its cards (`ReviewTicketCard.svelte` for a Ticket, `ReviewPersonCard.svelte` for a Manager or The Boss). A Ticket shows its own title. A Manager or The Boss shows its name, although the top line names it too, so that every page starts in the same way. A page without a recap shows only the title. The queue read carries the recap. A recap that an agent writes in the background shows only after the owner acts on the card, because another line would move the buttons (`web/src/components/ReviewHead.svelte`).

A visit starts each time a page opens or the User returns to it: from the queue, from another page, from an open file, from a hidden window or from the skipped cards. Then all messages that already wait in a conversation join its one card, and everything else keeps its arrival order. This includes items that a delayed queue update reveals. While the card is open and the window is visible, each new arrival goes below what the User reads or types. That includes a new version of a proposal. Only a message that arrives during this visit has a card of its own, below the others, with the heading **New message**. At the next visit it joins the one card. What is still at work in its card goes on in the one card: a reply on its way, a voice note or a file that loads. In the browser and desktop app, Review reads the latest sequence in each unread conversation for that card when the visit starts. It compares messages with those numbers even if the queue answers first. The order holds until the owner leaves the page for another one, also after an open file or a visit to another page. The keys pressed on the page act on the top card only: they send its reply if it is a message, and they approve only if it is a proposal. In a note or a reply they act on that box. A part that arrives behind an open file gets no controls under the file.

Decisions, replies, read marks and answers use the same commands as their own pages. Each finishes only its own card. A reply or Mark read on the card of a conversation finishes all messages that it shows, and none that it does not show. The answers of a form finish only the message of that form while another form on the card waits. If a page shows two or more cards with unread messages, its three dots have **Mark all read**, which finishes the messages that the page showed and nothing else. Skip covers every card that the page showed, but not one that came in behind an open file.

A reply in words or a read mark finishes a message even when it contains a blank form. An answer sent from a form finishes only that form while another form in the message waits. The read buttons wait while the affected message has a draft, an edited answer or a recording. Send or clear the draft to use them. Skip still lets the User set the page aside when the recording ends.

The server keeps one read mark for each conversation, and the finished messages past it (`finish_owner_messages`). If the owner finishes a new message first, it stays finished, also after a reload and on other devices, and the older one still waits. The mark moves when the older one is finished too. A reply to the newer message sends no read mark, because the mark covers all earlier messages. It names the message in `owner_finished_sequences`, and the server finishes that one when it accepts the reply, also if the page is closed by then.

The one card of a conversation shares its unsent words with the chat. A message that arrives in view has its own draft. When its card goes away or joins the others, its words and files move to the chat draft. After a reload, opening the chat also recovers the reply and any saved voice notes, even if the card has left Review. An open reply box keeps its draft, including in another tab.

In one browser tab, Review, workspace pages, and file previews share the words and files in each [composer](conversations.md#one-composer). A reply belongs to a Ticket, Manager, or Chief. Each proposal and each question has its own draft. Skip and reload keep the words and the file references. Uploads continue when the User leaves a page in the app. A successful send or decision clears only the submitted words and files. A refusal or an uncertain result keeps it.

The controls stay below an open artifact. Replies, notes, and typed answers accept the same files, including videos. Text entry never chooses a proposal decision. See [Skipped cards](#skipped-cards).

Approve and Send back submit the complete note with the exact visible proposal. The successful decision saves one attributed instruction for the Worker. A stale proposal fails without a success message. Retries keep the same decision identity and cannot duplicate the decision or its instruction.

The conversation system delivers that instruction as the start of the Worker's next opener. The opener records each decision: what was decided, on which field, by whom, and the note. The conversation shows each decision as its own row and folds the Worker brief after it. The owner's decisions with a note show in Focus and Full. Decisions by the Chief or a Manager, and decisions without a note, show in Full only. A busy Worker receives it through the existing queue. Queue admission does not prove receipt. Undelivered notes survive stage changes and restart. An uncertain delivery stops automatic replay. The existing explicit Worker Restart authorizes recovery, including another attempt when the previous delivery remains uncertain.

Protected decision operations retain the exact command and its outcome with the Ticket transition. The receipt includes the submitted note. A lost response can be recovered without a second decision. A receipt proves the transition, not delivery of a note or guidance into a conversation. Send-back guidance and approval notes must fit the canonical limit before any receipt stores them. Receipt lookup reveals only the caller’s own operations. Unknown and other actors’ operations return the same supported absence. A new operation can change the Ticket, so submission refuses an unavailable identity without exposing its saved contents.

The browser and iPhone use this same route. Both save a decision on the device before they send it. With no answer after 0.4 seconds, or with the connection down, the card moves on and the decision waits. The browser sends it when the live connection is ready again, when the app opens, and after a short wait when the server gave an error. The [outbox](#the-outbox) holds it. Each send first asks for the receipt of the saved operation. One lock per decision covers all tabs and windows, so a decision counts once. The Ticket page offers Undo while no send has started. The sidebar marks a Ticket whose decision waits with a clock, and the connection card names what waits, goes, went through or came back.

A decision that did not count comes back with its reason, its note and its files, also after a reload. It is the next card, and it never replaces the card on screen. This happens when a newer proposal came in, when the server refuses the decision, or after five server errors in a row. A lost network has no limit. An answer that is not our server's own refusal, such as a proxy's sign-in page, never counts as a refusal. If the server asks for an update or a sign-in first, the decision stays saved.

A proposal can be decided on another device while the browser is offline. The browser's decision then has no card to come back to. The connection card says that the proposal was already decided, and stays until the owner opens it or closes it, also after a reload. "Open it" shows the note and the reason on the Ticket page. If the Ticket moved to a later stage that waits for the owner, they show on that stage's card. If the Ticket was deleted, the card says so and leads nowhere. The card says "went through" only for a decision that this window saw count.

Review and chat use the same permission card. The request starts open. The negative answer comes first. The menu beside the main answer holds broader grants. Number keys cannot answer a permission request. A question shows its numbered options and a field for the owner's answer, and Send answer submits them. A key request shows the same form as in its conversation, and so does a sign-in that an agent needs. A sign-in that many agents need is [one card](connections.md#cards-and-late-answers), on the page of the first who asked, and it names the others who wait. If the first one leaves Review, the card goes to the next one. A skip stays with the page, so a skipped card that moves is new again. An [action that waits](connections.md) shows with its content and its answers. The ask itself is read from its conversation, and a key request from the conversation record. A card leaves when its own answer closes the ask. It never leaves because its read finds no ask, so the screen counts what the badge counts. Navigation holds up to 4 KB per ask. Review reads larger connection and key requests from their saved cards. It reads larger program questions from the conversation. The queue carries each available request and the sequence of each message, so a device can act offline on a card that it never read. The phone's outbox can send each answer with an operation ID and resend it, because the server returns the saved fate for a repeat ([conversations](conversations.md#models-and-asks)). An answer takes away only its own card. If an agent has more than one open question, each has a card.

If the index is unreliable, Review says “Unavailable.” If a queue refresh fails, the browser keeps the open card and file in place. So it does while the index is unreliable. The final page shows “Unavailable” until a successful read restores the counts and return buttons.

On iPhone, Review and its badge share a snapshot of saved outgoing work. A card that ends elsewhere stays open and in place with its decision off, until the owner leaves it or opens the new version ([iPhone Review](../ios/Review.md#the-queue)). Each message has its own reply box and read button. The file viewer uses the controls of the card that opened it.

## The outbox

The browser and the desktop app keep work in one outbox until the server has it. Replies use the [conversation queue](conversations.md) and its check with home before a repeat. The other entries follow these rules.

| | Safe to repeat | Must count once |
|---|---|---|
| Work | Skips and Mark read | Decisions |
| Two entries for one thing | They become one | The second is refused |
| Before a repeat | Nothing | The outbox reads the receipt, under one lock for all windows |
| The server refuses it | It ends | It comes back with its reason |
| Server errors | It waits without an end | It comes back after five |
| The browser cannot save it | It lasts for the visit | Nothing is sent, and the card says so |

Each entry has the server's `scope` in its name. A decision made before the page knows the `scope` is saved without it and goes at once. An entry stays under the name that it got, also a decision that an older build saved. An open window of that build finds a decision only under its own name, and keeps its card closed while the entry is there. A window of the older build cannot see a decision that a window of this build saved, so both can decide on one proposal. The server counts the first one and refuses the other. This lasts only while both builds are open. After the server accepts something, the outbox hides it in Review until the queue shows it. A decision is never removed because of its age.

## Skipped cards

The server keeps one skipped list for the owner, and the browser, the desktop app and the iPhone all use it. A skip on one device skips the card on every device, and a card that becomes new again is new on every device. The iPhone joins the marks of the cards that it showed. See [Review on iOS](../ios/Review.md). The list has no owner part on purpose: Regular Staff has one owner per server.

A device sends the mark from the card to `POST /api/review-skips`. The server keeps each skipped request and the latest proposal and message marks. A retry or a skip from another device cannot undo a skip. Each write discards skips for resolved cards. A temporary block preserves skips for the held items. The owner and Chief can skip cards. The server holds at most 500 skips.

The Boss moves pages with `panels move-review-cards new` or `panels move-review-cards skipped`, and names each page with `--ticket`, `--manager` or `--chief`. The command moves every named card, or none if one is not in Review. A move to skipped is the same as Skip on the whole card. A move to new deletes the skip on the server. It moves the whole page. An offline device can still send an older skip later, which skips the card again. `staff review` shows which cards are new and which are skipped.

A skip goes into the device's outbox first, and the device sends it at once. A skip in the outbox survives a reload, a restart of the server, an update and a relaunch. The page shows the server's skipped flags, and a skip in the outbox hides only the exact mark that it skipped. After the server accepts a skip, the outbox holds the card back until the queue shows it as skipped, or until a read of the queue that began after that. Such a read is right even when it shows the card as new, because The Boss can move it back.

The browser and the desktop app send the outbox from every page: on the press, when the live connection returns, when the app opens, and after a wait that grows from 5 to 30 seconds with each failure. A new connection sends at once, and its waits start again at 5 seconds. Skips that go together share one request. Only the server's refusal of one skip ends that skip, and the others go again at once. A server error, a timeout, an ended sign-in or the answer of a proxy keeps it, however often that happens. Each Ticket or conversation has its own line, so one that waits does not hold another. Each also has its own saved entry, so a skip in one tab cannot erase another Ticket’s skip. The entry has the server's `scope` in its name, which stays the same after a restart. The queue read and the sidebar's feed both give it. `installation_id` is new at each start of the server, so it cannot name saved work. Skips that an older build saved are taken over when the page opens. That build did not write the lasting name, so the page cannot tell which server they were for. The desktop app clears its storage at a change of server, and a server ignores a skip for a card that it does not have. Skips of a server that nobody has used for 30 days are removed. If storage is blocked, a skip lasts for the visit only.

Review has two passes. "Review new" shows new cards. "Review skipped" shows skipped cards. The button stands in the top band of each card, with the count. In the skipped pass it reads "Review new". The final page offers both buttons when both kinds wait. Each pass keeps its order while the owner goes through it: a skip hides the card and moves nothing.

A skip remembers the proposal, the newest message in each conversation and the exact request on the card. Only a new proposal, message or request brings the page back, and then the whole page is there, with the cards that were skipped. The reason of the new card can stand in an older one. The server checks each card. After a decision, the browser and desktop app count only the cards that remain, even before the next refresh.

A skip also remembers whether it covered everything on its page. Older iPhone builds can still skip one part.

The queue comes whole, with no windows and no tail reads, so the counts are exact however many cards are skipped. A skipped card that changed is new again on the next read, and the count moves with it.

## The first text on how to work with the owner

[The memory](memory.md) writes one text for The Boss and all Managers. The first one waits here, and nobody gets it before. The card shows what it is, the text, Yes and "Change it". A skip holds until the memory writes other words. It counts as one card in the browser, the desktop app and `staff review`, after the pages of all people and before the claims. A locked text has no card. After the yes, later texts start by themselves and do not come here.

The queue read gives the card in its own part, `working_text`, for the same reason as the claims. The iPhone and the Live Activity do not show or count it.

## The claims of the night

All claims that [the memory](memory.md#the-claims-of-the-night) suggests wait on one card. It counts as one card in the browser, the desktop app and `staff review`, and it is always the last one, also after the cards that The Boss placed. Accept and Reject take a claim away at once. "Reject the rest" rejects only the claims that the page showed. A skip holds until a night finds a newer claim.

The queue read gives the card in its own part, `claims`, and not among the entries, because an installed iPhone app cannot read an entry of a kind that it does not know. The iPhone and the Live Activity do not show or count claims.

## The order that The Boss sets

The Boss puts cards first with `panels order-review-cards <ID>...`, in the order that he names them. An ID is a Ticket ID, a Manager ID or `chief`. New and skipped cards each go first in their own pile. Cards that already have a place follow the named cards, and all other cards follow oldest first, so a new card goes behind the placed cards. The command changes nothing if one card is not in Review. `--oldest-first` removes every place. `staff review` marks the placed cards.

A page has one place, so everything on it moves together. A place ends when the wait ends: the owner answers, or the agent replaces its proposal. It also ends when the card moves to the other pile. Skip on a card that is already skipped keeps its place. A card that comes back after an answer goes to its place by waiting time.

The server keeps the places in `review_places` and sends the queue in this order. The browser and the iPhone show the entries as they come.

## What the iPhone app gets

The iPhone reads the heading and ordered `cards` of each entry. Each time the User opens or returns to a page, all waiting messages of a conversation stand on one card with one reply field and one Mark read, as on the web. Only a message that arrives while the page is visible in the foreground gets a card of its own with the heading “New message”, and it joins the others at the next return. An app from before this change shows a card for each message. If a waiting entry lacks `cards`, Review says “Update the home to use Review on this iPhone.” It ignores unknown card kinds. Each message and request has its own identity. The phone finishes an individual message with `finished_sequences` and a zero `through_sequence`. Every reply carries `owner_finished_sequences` with the messages that its card shows. If the card shows several messages or an older one waits, `owner_read_through_sequence` is zero. The home finishes the messages when it accepts the reply.

The server still sends the old fields (`proposal`, `messages`, `message` and `ask`) for installed builds that split pages. The Lock Screen keeps those counts.

## Where it shows up

Review is a primary destination in the browser, with a count, and the root page on iPhone. The final page summarizes new and skipped items, shows active agents, and lets the owner message or open Chief and return to the new or the skipped cards. Its composer shares Chief’s draft. In the browser, replies use the same [send and queue behavior](conversations.md#how-a-send-works) as conversations: a review reply steers into the running turn, so a busy agent gets it at once. A model change, a backend that cannot steer, a refused steer or an offline machine can hold the reply. A reply with attachments follows the same file preparation and queue rules as a conversation send. A reply is done when home accepts it, held or not. It is not drawn on the card while it goes. The box keeps its words, greyed, and takes no keys until the send answers, so a stray key cannot hold the card. Its send button spins, then shows a green tick at acceptance, a red cross when it was refused, or an amber question mark when it may not have arrived, and a refused or uncertain reply returns to the box. If the browser cannot save the box with that reply in it, the reply stays above the box with **Edit** and **Remove**. A message card leaves about half a second after the tick, even while the turn runs. The reply then lives in the destination's sent-message ledger, as any other send does, until its row arrives. A failure after acceptance shows in the recipient's conversation, as a refused or uncertain message with Try again and Edit. Where the box stays on screen, such as the final page or the bar under an open file, it says "Queued. It goes when Chief finishes its turn." for as long as home holds the reply. Skip and Open conversation let the owner move on. Regular Staff checks for a lost response by message ID. Try Again stays tied to the original destination, and Edit returns a refused reply to the draft. An interrupted upload can return to the draft so the owner can attach the file again. The browser asks for Chief's current conversation at each send, so a message still reaches Chief after it starts a new conversation. The iPhone sends without a conversation ID, so the server delivers to Chief's current conversation, and a resend with the same ID lands once. Agents read the same queue with `staff review`. [Notifications](notifications.md) are a separate path. They tell the owner when a new item needs attention and link to the Ticket.

A file linked from a card opens over that card, inside Review. Under it stand the controls of what held the link: the note, Send back and Approve for a proposal, or the reply for a message. They are the card's own controls and keep the same note. The file's bar has the viewer's Back, Forward, Open outside and Close, as on a Ticket (see [the desktop app](desktop.md#links-and-the-artifact-viewer)). Close or Escape returns to the card. While a decision or reply is sending, the file stays and its bar is busy. When it succeeds and the card is finished, the next card comes in over the open file, and the old card does not show again. Skip does the same. When part of the card is left, such as messages after a decided proposal, the file goes back to the card, and only the decided part leaves. A refused decision and a refused or uncertain reply keep the file open and show the warning in its bar. The draft stays editable. A decision that waits for the connection moves on as a success does. A decided card leaves before the queue's refresh confirms it. A reload shows the card without the file. On iPhone, the file viewer also keeps the proposal controls. Review returns to the queue after the phone saves the decision.

## A final page that The Boss makes

On a computer, The Boss can replace the final page with one HTML file. `staff review-page guide` gives The Boss a copy of the standard page and the rules, `preview` makes pictures of a page in several windows, and `save` puts it in place. Only the owner and The Boss can save it. The database keeps one page, with its action buttons and who its message box can write to. The box uses the same controls as the standard page. If several recipients are available, the choice has its own row above the box.

```
saved page ──> sealed frame <── live facts: counts, cards, staff
                    │ a press only names something
                    ▼
     Panels: start a pass, open a card or an agent, run a saved action
```

Review keeps each portrait until its character, eyes, color or black and white choice changes. Only changed portraits cross into the frame. The page gets the full staff list with its pictures on each update.

The HTML stands in the same [sealed frame](tickets.md) as the HTML of a proposal. It cannot act and cannot scroll. It can start a pass over the new cards, the skipped ones, or the cards of one agent, and it can use the [action buttons](managers.md) that are saved with it. Such a button works for The Boss, or for the Manager that its action names. It cannot decide or skip a card. The page sets only the position and width of the message box. Regular Staff hides any decoration on that space and draws the standard chat box at full size, even when the page shrinks. A long message makes the page smaller, down to 80%. After that, the text scrolls inside the box, so that the return buttons stay whole.

The page can also hold the charts of a Manager page. They are saved with it as `charts`, and the HTML leaves a place for each: `data-panels="chart"`, or `data-panels="figure"` for one number in a sentence. `data-regular-staff` is the same mark under its new name. Regular Staff draws the same chart component over the place, with the [readings of Manager pages](managers.md), so a missing or late number shows in the same words. The HTML gets no number. It gets the height of a chart, and the width of a figure, which tells about how many digits it has. The page waits up to three seconds for its charts before it shows, so that its words do not jump. A press in a chart does not move the page. A chart that takes input is refused, because the HTML can move it under the pointer. The preview reads unsaved charts through `POST /api/managers/chief/review-page/readings`, which saves nothing.

The standard page shows when no page is saved, on a phone, while the queue is unavailable, and when the page of The Boss fails. It fails if it does not load or answer, if one of its two return buttons is not there to press, or if it would need less than 80% of its size to fit. **Standard page** in the top line shows it at any time.

## How it moves

Each card is a whole page: its owner, its scroll and the count of cards left move with it. The next page comes from the right and covers the last one, which moves under it at a slower pace and under a shade. This is the move of the [page swipe](desktop.md#the-page-swipe), with the same values, and every action goes this way. The whole top line, including Open, Skip and the menu, moves with the card on entry and exit, as do the note box and all buttons. In the first 150 ms of a new card, a press on a control and the keys that decide, skip or open do nothing, because nobody can have seen that card yet. When a page slides in or the rest of a card moves up after a decision, a press of a mouse does nothing if another control stood where the mouse went. For a finger or a mouse without a clear target, a press does nothing if another control stood at that point less than 300 ms before (`web/src/lib/review/pressAim.ts`). Review prepares the next card in advance. It reuses each part only if it still matches the queue. If the reader moves on early, the title and available parts appear right away. The rest appear as they arrive. The final screen arrives the same way, and so does the way back from the final screen: every move comes in from the right. A decision that finishes the card sends its open file under the next card. Otherwise, wider than a phone, a file opens at once, [slides](desktop.md#the-page-swipe) back to the card when the reader closes it, and goes at once under a decision. On a phone a file is a layer on the other axis: it rises to open and drops to close. On a Ticket with a proposal and messages, a decided part leaves to the left and the rest of the card closes the gap. The deck moves the original card. Every move runs on the move timing of the [motion engine](design.md#motion). If the reader acts while a card still arrives, it goes on from its position and under the next one. With reduced motion every change is a short fade, and a file appears and goes at once.

The Ticket page follows the same rule. A file linked from its proposal opens with the note and decisions in place of the conversation. A file linked from anywhere else keeps the conversation under it.

## Decisions that shape it

- **Review is derived, not stored.** It cannot drift from the proposals and messages it shows. The one exception is the count of claims, because the claims are in GBrain. The server writes it again each time it reads them.
- **Only what is addressed to the owner.** Supervisors handle what is addressed to them, so the owner's queue stays short. An ask is addressed to the owner because no agent can answer it.
- **Fail closed.** An unknown queue is shown as unknown, never as empty.

## Code

- `server/navigation/`: the index and Review membership (`views/review.ts`). `views/review_cards.ts` builds the one Review queue read: the page of each person, its cards, order, skips, marks and counts.
- `web/src/routes/ReviewRoute.svelte` and `web/src/components/Review*.svelte`: the pass and its cards. `web/src/lib/review/shown.ts` owns what is shown, a card or the final page. `ReviewAskCard.svelte` draws and answers an ask.
- `server/memory/working_text/store.ts`: `read_working_text_card` and `skip_working_text_card` give and skip the first text. `web/src/components/ReviewWorkingTextCard.svelte` draws it.
- `server/review_skips/claims.ts`: the row of the claims card. `web/src/components/ReviewClaimsCard.svelte` draws it, and `web/src/lib/review/memoryCards.ts` adds both cards to the counts.
- `web/src/lib/outbox/`: `outbox.svelte.ts` holds work that is safe to repeat, `countedOutbox.ts` holds work that must count once, `messages.ts` keeps the shared message queue, and `sender.ts` schedules sends. `web/src/lib/review/` tells them about skips (`skipStore.svelte.ts`), read marks (`readMarks.svelte.ts`) and decisions (`decision.ts`).
- `web/src/components/reviewPage/` and `web/src/lib/reviewPage/`: the final page of The Boss. `insidePage.js` runs in the frame. `ReviewPageCharts.svelte` draws the charts, and `web/src/lib/pageKit/pageReadings.svelte.ts` reads the numbers for this page and for Manager pages. `server/managers/review_final_page.ts` saves the page, and `server/managers/review_page_cli/` holds its commands, its guide and the standard page to start from.
- `web/src/lib/review/deckMotion.ts`: the moves, and `web/src/components/ReviewDeck.svelte`, which holds the one thing on screen.
- `ios/RegularStaff/Features/Review/`: the native pass and its saved-work snapshot.

_Last verified: 2026-12-31._
