# Review on iOS

Review is the root at launch and opens on its summary. Each card has one
purpose: a proposal, one conversation's unread run, or an agent's ask.

A swipe on a wide table, code block or attachment strip stays there, even at its end.
If the content fits, the card keeps the swipe. Message images and files open in the chat viewer.
A sent answer hides a question in the saved list only when the conversation and request IDs match.

## The queue

The queue comes directly from the server-owned `GET /api/review/queue` resource (`ReviewResources.queue`), which `ResourceOwner` caches offline in `LocalStore` and refreshes via version probing on every change signal; desktop and web read the exact same endpoint. The server admits one entry per Ticket (its proposal, unread conversations, and ask) and one per Manager or Chief conversation (its unread run and ask), with per-part `skipped` flags and stamped `skip_mark`s already evaluated on the server. The phone flattens each entry into atomic cards in server order: the proposal, then each unread run, then the ask. The Sidebar badge uses `counts.review` from the navigation view (falling back to the queue's entry total) minus Ticket entries whose only wait is a proposal with a waiting outbox decision. When the server returns `available: false`, Review fails closed and displays "Unavailable." instead of "All clear."

The shell owns Review's session and keeps it current wherever the owner is. Only the owner leaves the
card on screen. A later refresh that adds older work leaves the card in place, and so does a queue that
is missing or unavailable. When the server drops the card, because it was read, decided, answered,
filed again or settled elsewhere, the card stays where it is with its decision off:

- A line and one button take the exact place of the decision buttons (`ReviewDecisionRow`), so no text
  moves. The hidden buttons keep the height.
- The line says what happened: "The Boss reviews this now.", "You approved this on another device.",
  "You read this on another device.". For a proposal the phone reads the Ticket once and uses its last
  decision only when the proposal number is the same. Without a sure reason the line says "This no
  longer waits for you."
- **Next card**, Skip or the swipe moves on. The same card becomes live again if it returns to the queue.
- For a proposal that the Worker filed again, the button is **See the new version**. The press opens the
  newest version at its top. Until then the phone does not load that version ahead.
- A half-typed note, its files and changed answers go to the new version as it opens. With no new
  version, they go below the words in the message box of that Worker, unsent, when the owner leaves the
  card. A half-typed reply or answer goes there too.
- A message that comes in while its card is open shows below in a card of its own, with the heading
  **New message**. Messages that were there when the card opened stay together. This is also true for a
  message that comes in while a file or another app covers the card. If the first message is read on
  another device, the card stays live while a newer one waits.
- One reply box, Mark read and Skip serve the whole screen. They finish only the messages that the owner
  has seen: those that were there when the card opened, and each new message once its end was on the
  screen. After a reply or Mark read, the messages that he has not seen are the next card, without the
  finished ones. After Skip they stay in Review as new.
- An act of the owner on this phone still moves on at once: a decision or a key saved on any page,
  Delete, Backlog, or Archive of the Manager.
- A title or recap that changes while the owner reads waits until the card is at its top again.

These also hold a card that the queue no longer has:

- its own exit, while the card fades after the owner handled it here;
- a refused decision, which comes back as the next card with its reason and
  the saved note. The open card stays as it is. If that card is the newer version, it opens
  again with the reason when the owner skips it. Each refusal is the next card once, then keeps
  its place in the queue; Skip moves on;
- a refused note that no waiting proposal can take: the proposal was decided, the Ticket was
  deleted, or the newer version has a note of its own. Its card has no Approve and no Send back.
  The note and its files are in the message box, to send to the Worker, change or copy. For a
  deleted Ticket the note can only be copied. The card stays until the note is sent or
  dismissed. It says "already decided" only when
  the phone knows it, and shows the saved reason otherwise. Only the phone knows this card, so
  its skip ends with the app;
- a proposal that the queue dropped while the live view still shows it with the owner. The card
  waits for that view, which says if it moved, was decided, or is blocked or in the backlog. A move
  gives the proposal a new number, so the phone knows it by Ticket, field and filing time. A move the
  owner makes from the card's own Reviewer sheet takes the card away.

A card handled here stays hidden until its saved work or the server queue hides it, so it
never shows again before then; a refusal brings it back. A mark read or reply on a message card
hides the messages up to its read bound until the server applies it. A newer message shows at once. A refusal or a move that happens while the owner is
elsewhere just waits for the summary screen.

Skip follows the web's rule (see [Review](../docs/review.md)), with the differences below. The
server evaluates all accepted skips on `GET /api/review/queue` and stamps each card's `skip_mark`,
so a skip on any device skips the same card everywhere across the entire queue with no window cap.
Review has two passes. Review new shows the cards that are not skipped. Review skipped shows the
cards that were skipped when the pass began.

- **Per card.** The phone splits a Ticket into cards, so it sends that card's server-stamped
  `skip_mark` to `POST /api/review-skips`. Its message mark stops at the newest message the card
  showed, so a message that arrived while the card was open stays new. A new message brings back
  only its message card; a skipped proposal on the same Ticket stays skipped.
- **Instant passes.** Because `GET /api/review/queue` returns the whole server-evaluated queue,
  switching between Review new and Review skipped is synchronous with no tail-window reads or hold
  timers.
- **Offline buffer.** The phone persists only skips that have not reached `POST /api/review-skips`
  yet, under the server address and the queue's `scope`, the server's lasting name. An offline skip
  hides its exact card mark across relaunches and server restarts, and flushes when the connection
  recovers. Once accepted, the unsent entry clears and `/api/review/queue` refreshes. Only a 400
  from the server that names one skip by its place in the batch ends that skip, and the others go
  again. An ended sign-in, the answer of a proxy or a server error keeps every skip. Unsent skips
  untouched for 30 days are removed.
- **Older names.** A home without `scope` keeps its skips under `installation_id`, which is new at
  each start. When `scope` arrives, every skip under an old name of that address moves to it. An
  old record goes only after the skips are saved under `scope`. If a home steps back to a release
  without `scope`, the skips under `scope` wait on the phone until it sends `scope` again.
- **Another server.** When another `scope` or another address answers during a run, Review returns
  to its summary and starts over with that server's pending skips. A restart with the same `scope`
  keeps the pass open, and so does the first `scope` of a home. Without `scope`, a new
  `installation_id` counts as another server.
- **Counts.** Each card counts as skipped when the server marked it `skipped` or an unsent local
  skip still covers its mark. A card skipped in this pass that gains a newer part counts as new,
  though the active pass still hides it.

## Summary screen

At launch and when Sidebar Review, a Review notification or the Live Activity opens Review,
the summary shows. Select Review new or Review skipped to start a pass.
A Sidebar selection clears Review’s pushed page path. Ticket-specific links still open the Ticket. The summary also shows after
the last card. Leaving and returning to the app keeps the same card, also when it ended
meanwhile, and a page or artifact opened from a card returns to it.

Its counts come directly from the server-evaluated cards (minus any handled outbox work and with
any unsent local skips applied). It reads, in two tones at one upper-centre baseline:

| State | Lines | Buttons |
| --- | --- | --- |
| New and skipped | `3 to review.` / `1 new, 2 skipped.` | Review new, Review skipped |
| Skipped only | `2 skipped.` / `Nothing new.` | Review skipped |
| New only | `2 new.` / `Ready to review.` | Review new |
| Clear | `All clear.` / `Nothing to review.` | none |
| Unavailable | `Unavailable.` / `Review can’t load right now.` | none |

The buttons use the quiet charcoal fill, never the accent. In a card's top bar, beside
Open ticket, the new pass offers `Review skipped (n)` and the skipped pass offers
`Review new`. A plain line, `4 staff working`, sits above the composer when staff work; without it
nothing moves. The count is `running_conversations` from the navigation view, and
the line hides while that view is not current. A line of the same style, `2 messages and 1 decision go when you’re back.`,
shows above it with the connection banner while decisions, replies, answers or messages to The Boss wait. Open Chief sits in the top bar. Message Chief is anchored at the
bottom and shares Chief's draft text and attachments. One outbox save queues the
message and clears the captured draft if it still matches. A failed save leaves
the draft in the editor. The server sends the message to Chief's current
conversation or starts one. Review reads delivery status from the outbox index.
If that read fails, the draft stays editable and Retry checks status again.
A refusal restores the draft if no newer edit exists, with a red sign in the box. The sign leaves when
the words change, or for a file when the file is out. What goes from that box takes the place of the refused message. A message
that may have arrived stands above the empty box with a gray sign, and the next message can go first. See [Offline](Offline.md).
Pull down
to refresh works on the summary and on every card.

The same two lines appear outside the app as the Review Live Activity. The server counts the cards new and skipped from the shared skips, and the activity says them in the same words (`ReviewCountWording`). See [Notifications](NOTIFICATIONS.md#review-live-activity).

## Cards

Every card has a title, a recap and its own controls. The top bar opens the Ticket or conversation.
It also has a menu for page actions. On proposal cards, Skip stays beside that menu.
If space runs out, the pass switch and then Open move into the menu.
Other cards keep Skip below their content. Each swipe or Skip affects one card.
Delete asks for confirmation. Cancel keeps the draft.
After Delete or Save for later, the queue drops all cards for that Ticket. Review shows
the next card in the same pass or the summary.

Review uses the system font throughout and two button
tiers: the quiet secondary fill and the accent fill with dark ink. Failures show on
the card itself; there are no toasts, banners or connection notes.

Swipe left past 30% of the screen to skip, or use Skip. The swipe never approves.
The card follows a leftward finger drag; releasing short of the threshold returns it
without bounce. Skip uses the move timing. The next card enters when the exit ends.
Reduce Motion keeps direct finger control and uses the shorter state timing for fades. Writes give
light feedback on submission and success or error feedback on response. Skip gives
a light impact on proposals and selection feedback on messages and asks. Crossing the swipe
threshold gives a light impact.

The next cards are read ahead, three at a time with the shown one: a proposal with its
workflow, a message with its unread run, an ask with its wording. Each read is
also saved on the phone. Offline, a card uses that saved copy, so a decision, Mark
read and an answer still save. A card this phone never read acts on the cached
`/api/review/queue` entry instead. A proposal card that this phone never read waits
for its first read.

A proposal card reads the Ticket from the same shared copy as the Ticket page
(`TicketResources.detail`). While Review is open, it holds the copies of the shown card and
the next two. The card keeps its own Ticket after each read, so a change of the shared copy
moves nothing under the reader. It takes the shared copy again when it opens, when its
Ticket changes, on a pull and on a new connection. Only the field, the time and the number of
the proposal say if the proposal changed. The card reads the Ticket directly (`GET /api/tickets`)
in these cases, and the shared copy counts again only after a new read:

- before and after a change of Reviewer
- after the server refused a decision on the card, but not after the phone gave up sending it
- when the shared copy does not hold the proposal that the queue names.

The mark for that new read is only in memory. It goes after a restart, after five minutes
without use, or when memory is low. With no network, the card can then show the Reviewer from
before the change. The server refuses an approval or a send-back made from it.

The server checks the proposal number and the Reviewers of each decision, so an old copy
cannot approve a changed proposal.

Each message carries its newest message sequence to the
owner (`latest_sequence`), and each ask carries its `pending_ask` while it is 4 KB or less.
A message card then shows only its title and recap. Its Mark read reads through that newest
message, so a later message stays unread. This is a deliberate exception to "Mark read
acknowledges only the displayed run": the card shows the run as the queue last saw it. A run
the card did read always bounds Mark read. Reply waits for the run. An ask card shows the
queue's ask and answers it through the outbox, but only in place of no read or a read made
before that ask was raised. The cached ask counts only while the server was last confirmed
under an hour ago. A tap after that puts the card back to waiting. A card kept offline
longer than that waits for the connection, as does a card whose ask is larger than 4 KB.

### Proposal card

The proposal starts with the stage and Reviewer on one line, the same header as on the Ticket page.
The Reviewer key says whose review it is, for example "Your review", and then shows the face. Reviewer sheets show a face beside You, Manager and The Boss, and the mark of its tool beside an agent, when the line fits, and omit faces at accessibility text sizes.
The Reviewer opens a sheet that moves this review: a choice between You, The Boss or the Manager, and an agent, whose line opens the model sheet,
and an optional note for them. The keyboard stays closed until a press on the note. Change sends the move
and the note in one edit, after a read of the Ticket. If the proposal changed, nothing moves and the
sheet says so. Review holds the card while the sheet is open, so a new proposal cannot appear under a tap.
The typed note stays on the phone for that proposal until a Change succeeds.
After a lost answer, the next Change counts the move as saved only if the same proposal waits at the same stage
with the new Reviewer. A move needs a connection.
It never waits, because the server does not check the proposal on this edit.
A server without `review_note` gets the move alone, and the sheet has no note. A server without
`review_conversations` knows no agent Reviewer, so the sheets do not offer one.
The Reviewer is off while a saved decision of the same proposal waits.
A proposal in parts is a card (`ProposalCardView`), here and on the Ticket page. If the app does not
know a part, or the server sends no parts, the text of the proposal shows. The files of a card never
change, so the phone reads each file once and keeps it with the
[saved artifacts](Offline.md#artifacts). For the cards that are read ahead, it saves the HTML first and
then the images.
The first paragraph leads. A long recap opens from three lines. An editable Brief shows Task setup.
The note, Send back and Approve sit inside the card. The two decisions share a quiet fill.
The approval that ends the Ticket says Finish, here and on the Ticket page: the next saved stage is Done.
At accessibility text sizes, the controls stay above the keyboard and the decisions stack.
The note accepts text, voice and files. A file alone suffices for Send back.
At a command stage the note takes text only. A file that it already holds stays, and both
decisions wait until the person removes it.
An empty request puts the cursor in the note. Brief omits Send back.
Without a Worker conversation the card explains why Send back is unavailable, except at a
command stage, where the command's next run takes the note.
If the first read of a card fails, the card shows the reason and Try again as soon as the server
answers anything else. During a loss the card stays quiet, because the connection banner explains
it. It reads again when the server returns.

The viewer docks the card's own controls below the file: a proposal's note and
decision row, or a message's reply and Mark read, on the card's decision, so a note
typed there is the card's draft. A decision, Send back, Skip, reply or Mark read there
follows the card's order: the card is held at the save, a sheet closes first, every
stacked viewer closes, then the queue moves on. When the card stops being the shown
one, the viewers close. A card that ends elsewhere stays the shown one, and its line and button
stand in the same dock.

The first Approve tap reserves the action and captures the displayed proposal and
note. The tap approves at once if no later stage in the plan on the phone has a Reviewer.
The request carries that plan, and the server refuses it if the plan changed. Otherwise
the tap opens the shared approval sheet, with the next planned review marked. The User
picks a stage and a Reviewer in either order, and the second pick approves. The request
names both, and all choices after that stage stay. The sheet ignores picks for 350 ms
after its list changes. It closes at the second pick, and the button on the card shows
progress while the phone prepares and saves the decision off the main actor. If the save
fails, the draft stays and the error appears on the card.

A home older than review plans sends no `stage_reviewers` with a Ticket. It takes an
approval only at the last stage, or just before a last Consequences. For the others, the
card, the Ticket page and an open artifact say "Update Regular Staff on your home first"
and Approve is off. The note, its files and Send back stay on. The Reviewer button there
shows the same sentence. A decision that such a home refused comes back with it too. The
sentence leaves when the updated home sends the Ticket again. An empty plan is not an
older home. `HomeNeed` holds the rule.

Review advances after the local save, as soon as any confirmation sheet finishes
dismissing. Delivery and receipt lookup continue in the background.

Review and the Ticket page check the proposal and reviewers again after preparing the note.
Approve and Send back check for an existing decision inside the same transaction that saves the new one.
A decision is saved before its card leaves the screen, with no receipt or status
row. It freezes its canonical command, with the note's pictures and files, its
operation identity and proposal identity once, so every resend is the same bytes.
An applied receipt clears the note and its pictures; a refusal keeps both.
It first looks up the original operation receipt, even if the Ticket already
advanced. Only an explicit receipt absence permits a POST with the same ID and exact
frozen bytes. The server commits the decision and receipt together. A lost response
is followed by another receipt lookup, so it cannot make a second decision. The
receipt confirms the decision, not delivery to an agent's prompt. Approval carries
the exact proposal id that was read; if the proposal changes, Review keeps the unsent
note and requires a reload. Proposal identities include the known proposal id, and saved
decisions mask only that exact proposal id. A newer proposal on the same Ticket takes
an older refusal at most once.

Build 21 reads proposal revisions on the previous server and proposal IDs on the
updated server. A decision uses the request and receipt format of the proposal that
the phone read. A saved revision command without a receipt fails after Update. The
phone keeps its note and requires a new review.

The microphone records AAC locally after permission, then calls the existing
conversation voice-transcription endpoint. Words join the note with one space. The
recording is saved on disk first, and the outbox transcribes it, including after
reconnect or relaunch. Meanwhile the note reads `saved`; it reads `transcribing`,
with a spinner, only while the request is in flight. A failed transcription keeps
the audio and offers Retry. Explicit discard removes it.

### Message card

Review gets the server read mark and the messages after it from
`GET /api/conversation/conversations/{id}/unread-messages`. The card keeps the text
already on screen if another device advances the mark. It adds only newer messages.
A newly opened card uses the new answer. Mark read waits for the refresh, but the
last message on screen at the tap limits what it marks.

After Mark read through a message, the card stays hidden until the queue read mark
reaches that message. Any messages still in the queue then appear, even if the first
remaining message has the same time as the old one. A refusal brings the card back.

A server error keeps the saved text and shows the reason. Without saved text, Mark
read stays off and Skip moves on without covering unseen messages. If the connection
drops, the banner reports it. Only then can a card without saved text use the saved
queue limit for Mark read and Skip. An old event answer can supply the text after an update.
The phone never asks the server for that old answer.

A message card shows its `Message` header, then the complete unread run as markdown,
attached images and files, and linked photos and videos inline. The dock holds the
`Reply…` composer with its inline send, then Skip and Mark read. Reply uses the same
composer, attachments and voice controls as Conversation; its draft is separate from
the conversation's and survives Skip and relaunch. The first Send tap captures the
conversation and the last message the card showed. Send shows progress during
preparation. The card can refresh while the reply prepares.

The outbox saves the reply after the app checks that the conversation is still current.
A local save moves Review past the covered run. A save error keeps the draft and
shows the reason. A later message stays in Review even if it shares the same card ID.
The artifact dock uses the last run the card showed. If the card showed no run,
the reply uses a zero read boundary and leaves the messages unread.

A lost connection or response resends the reply with the same
identity, and the server drops the repeat. A refused reply returns to its card with
its words and attachments and a red sign in the box, and the arrow sends the corrected words under a new
identity with the original read boundary. A reply whose upload failed does the same, since
its send never began. A refused reply or Mark read makes its
card the next one, once per refusal; only the conversation's latest
reply or read counts, and a later read point settles it. A reply that may
have arrived brings its card back after one minute, together with its gray sign and an empty box. Send again sends it as it was.

Mark read acknowledges only the displayed run, joins the outbox, and the card leaves
at once until the server's read point catches up. A card read ahead before its
conversation's latest event moved reads its run again as it is shown, with the
read-ahead run on screen meanwhile. An open message card follows the owner's current
conversation: after a replacement it says the conversation is historical, keeps only
Skip, and keeps its draft and displayed run. Open conversation pushes the conversation
page on top of Review; Back returns to the card.

### Ask card

Chat and Review read the current request from the conversation. A permission card
shows what the agent wants to do and offers only its own choices. A question can
take one choice or several. Each question that accepts other answers has a composer
for words and files. In a single-choice question, typing replaces the selection.
Send answer submits all questions together.
If the server marks the question with `can_decline`, Decline refuses it and the agent goes on.
It asks first when the answer has words, a choice or a file.

The outbox saves the answer before the Review card leaves. The matching request
stays hidden while the answer waits, even after a relaunch. A refusal brings the
card back with its editable draft and a red sign at the answer. In chat an answered question folds at once: "Rye. Answered.". A successful answer clears only
drafts without newer edits. See [Offline](Offline.md#ask-answers) for late answers.

A [key request](../docs/connections.md#saved-keys) is drawn from the view's record, with the
form Chat shows (see [README](README.md)) and "From" with the card's title. It docks
only Skip, because the form has Save and Decline. Both go straight to the server, so
they need the connection. A key request larger than 4 KB is not on the record.

A connection request shows here as in the thread. If a saved answer reaches a request that is closed
already, the home does not take it. Review then shows a card with the present state of the request, and
Dismiss removes it (`ReviewLateAnswerCard`).

An ask card leaves when its own answer closes the ask. When the ask ends elsewhere, the question stays
on screen and takes no answer.
A sign-in that the User finishes in the connect sheet is an answer too: the card leaves when the sheet
closes, not before, so the sheet can show its end.
If the queue cannot fit a key request and the conversation read has no open ask,
the card opens the conversation so the owner can answer there.

## Saved work

Review and its badge share a server-specific snapshot of saved decision, mark read
and reply summaries. An outgoing fact change or removal refreshes that indexed query;
queue evaluation reads memory. Draft edits, cache writes and unchanged outgoing saves
do not refresh it. A different server replaces it. Review pauses store reads while its
root is hidden or the app is not active. On return it restores selected reply status
and saved voice drafts.

Deployment status lives in the Regular Staff server row at the top of Settings, which shows
it without opening a page. Deployed expires at the server's valid-until time; expired
progress becomes Reconnecting. A failed or rolled-back deployment stays Problem.

## Focused verification

Host tests run with `ios/scripts/test-offline.sh` and use no server, browser or
Simulator.

- `ReviewQueueTests` checks the queue model: only the owner leaves the open card, a new
  version waits for its press, and a missing queue ends nothing; the summary after a selection;
  late callbacks after a summary selection, including a reopened card with the same
  identity; server-marked and pending skips, the four summary states, and the two passes;
  a refusal as the next card once, including one that lands during an exit; the
  reviewer-move line; and refusal cards built from each proposal's latest saved decision.
- `ReviewSkipsTests` checks the unsent offline skip buffer and session: a pending skip ends
  when its card gains a newer part, wire round-tripping with underscore conversation IDs,
  offline persistence across relaunch, the take-over by `scope`, flushing when online,
  ending only a skip that the server names,
  fail-closed behavior when `available` is false, new-before-skipped entry, and state reset
  when another server answers but not on a restart.
- `NavigationViewTests` checks navigation frame application, Ticket/Manager workspace
  presentation, `/api/review/queue` decoding (preserving underscore conversation keys in
  `skip_mark`, decoding `user_input` and `credential_request` `pending_ask`, fail-closed
  `available: false`, and Review badge calculation), and v8 navigation scope requests.
- `ReviewMessageTests` covers a complete 65-message run, bounded Mark read,
  refusal, relaunch and retry with attachments, a reply that may have arrived keeping its
  identity on Send again, Mark read and an ask answer saved from the phone's saved copy
  offline, the same from the window for a card never read, historical send prevention
  and recovery sender attribution. A held read and held delivery check that the first
  tap saves through sequence 66 and that 67 survives the exit on the same card ID.
  The artifact cases check the last shown boundary, a boundary of zero, and a refusal.
- `ReviewDecisionTests` covers approval with the visible proposal id, next gate and
  holder; changed proposals; the shared Ticket copy: a card read early and then revised, a new
  version with the same proposal, three cards offline after a restart, a change of Reviewer,
  and a refusal while the copy is old; the title of a deleted Ticket in chat; send-back guidance; a refused decision bringing back its
  note and attachments; voice; and deployment expiry.
- `OutboxRecoveryTests` (in `OfflineTests.swift`) checks that a decision's
  attachments are frozen before sending, resent as the same bytes after a lost
  request, and land once after a lost reply, and that a recording counts as
  transcribing only while its request is in flight.

Simulator checks reuse the offline stub (`ios/scripts/test-offline-simulator.py`) on
an already booted lane under its lock; `PANELS_OFFLINE_DEVICE` names the lane's UDID.
Run `ReviewFinalPageTests/testFirstTapApprovalFeedback` with `--review` and
`PANELS_APPROVAL_FEEDBACK=1` to hold the approval draft read, commit, dismissal and
server receipt independently while checking the real controls.
The permanent `ReviewMessagesTests/testSplitCardsSkipAndReturn` proves what model
tests cannot: on the real SwiftUI host the app opens on the summary, the proposal and
its Ticket's message are separate cards, Skip is per card, the top bar offers
`Review skipped (1)`, Review new leaves the skipped card out, an artifact opened from a card docks its reply with the card's draft and
returns to it, and Review skipped brings the skipped cards back. The same journey checks Sidebar Review from an open card,
and from Chief with a card retained. Its writes change the fixture, so it runs alone on a fresh
stub: `PANELS_OFFLINE_TEST=ReviewMessagesTests/testSplitCardsSkipAndReturn` or
`PANELS_REVIEW_SPLIT=1` selects it and turns on its fixture. A run that shares a stub with another method fails it instead of skipping it.
The runner's default Review messages run selects only the unread-reply method.
`ReviewMessagesTests/testUnreadReplyRefusalQueueAndHistoricalNavigation` reaches
Review through the Sidebar, replies through a refusal and follows the
conversation route. `ReviewQueueScreensTests/testCardsNeverReadActOffline` runs alone
with `PANELS_REVIEW_QUEUE=1` and `--review`. The stub fails every card's conversation
read, then drops every connection and adds a message. Mark read, a question and a
permission are each saved from the window and land once on reconnect, and Mark read
stops before the added message.

The one-off walk `ReviewMessagesTests/testFirstTapReplyWhileUnreadRefreshWaits`
runs with `PANELS_REVIEW_MESSAGES=1` and `--review`. It returns to the message card
under a held read, taps Send once, and checks that the card leaves and the fixture
gets one reply before the read resumes.

Use `PANELS_REVIEW_QUEUE=1` on the offline fixture for a one-off review of
card kinds and summary states. Model tests cover the queue and summary rules.
Simulator evidence does not establish physical-device haptic feel, frame rate,
the microphone or a live transcription provider.

`SidebarNavigationTests/testReviewSelectionClearsRetainedArtifactPath` is a one-off
walk with the split fixture and `--review`. A synthetic notification opens Chief
from an artifact without a Back action. Sidebar Review then discards the retained
path and shows the summary. The walk also checks a bare Review notification after
a card was open. It uses the existing loopback host and no APNs provider.

See [saved data and interrupted connections](Offline.md) for the outbox.
