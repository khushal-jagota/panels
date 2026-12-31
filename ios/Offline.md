# Saved data and interrupted connections

The phone keeps recently read Review, Ticket, Manager, Chief, and
conversation display in one SwiftData database in Application Support. The
navigation view restores admitted display, including reduced patches.
Conversation display retains bounded history. Saved display remains stale and
supplies neither subscription coverage nor read credit. Fresh subscriptions establish their
own authority. Navigation and conversation owners checkpoint at most once in 30
seconds during updates, and when the person leaves the screen or the app. A larger
conversation waits longer, up to two minutes.

The current owner reference in the navigation view selects the conversation on
screen. A replacement or a cleared reference supersedes saved transcript and
outbox IDs, and clears the old display before the next transcript arrives.
Unsent drafts and attachments remain with their owner. Explicit history links
retain their requested conversation and remain read only when it is no longer current.

Saved responses can supply display while fresh reads run. Review builds its cards
from the saved view, and a card whose read cannot reach the server
uses the phone's saved copy of its last read, so a decision, Mark read and an answer still
save. A proposal card uses the saved copy of the Ticket page. A card whose detail this phone never read acts on the saved view: its Mark read
reads through the conversation's newest message when the view was built, and its ask
comes from the view ([Review](Review.md#cards)). New responses apply
immediately, including changes that move rows. A failed refresh keeps the content
on screen with no note; the next stream event or pull replaces it. A short interruption of the server shows no connection notice. With no saved response, rough blocks appear after 300 milliseconds.

## When the home cannot be reached

The phone says why it cannot reach the home, from three facts it can see:

- **No network.** iOS reports no usable network path. A banner says "You’re offline.
  Messages will send when you’re back." "Back online." shows briefly when the network
  returns.
- **Tailscale is off.** The server address ends in `.ts.net` (any case, with or without
  a trailing dot), there is a network, and the phone has no Tailscale address: no `utun`
  interface with an address in 100.64.0.0/10 or fd7a:115c:a1e0::/48. A full-screen cover
  says "Tailscale is off" above navigation and open sheets, with Open Tailscale and a
  quiet Continue offline. After Continue offline, a banner says "Tailscale is off.
  Messages will send when it’s back on." Tapping it opens Tailscale. When the home
  answers again, "Back online." shows briefly.
- **The home does not answer.** Anything else. A banner says "Can’t reach studio-vps.
  It may be asleep, or its internet is down. Work waits until it’s back." The name is
  the first part of the server address. "Tell me when it’s back" changes to "We’ll tell
  you when it’s back." Only then, when the home answers, "studio-vps is back." shows
  briefly.

When decisions alone wait to be sent, each banner says what they do in place of its
sentence about messages: "Your approval goes when you’re back.", "Your note goes when
it’s back." or "3 decisions go when it’s back on." If a message waits too, the banner
keeps its own sentence. The Tailscale cover adds "Your approval is saved. It goes when
it’s back on." `SavedDecisions.swift` holds every one of these words, and nothing about
decisions shows when the connection returns.

The phone cannot tell Tailscale not installed from Tailscale off, or Tailscale on but
signed out from on. A Tailscale on the wrong account counts as a home that does not
answer, and so does a home saved as a raw Tailscale address while Tailscale is off. The
phone cannot tell a home that is asleep from one that is restarting or offline.

"Tell me when it’s back" works while the app runs. If the app is running but not on
screen, for example under Control Center, and notifications are already allowed, the
note comes as a local notification. The app never asks for permission for it. In the
background the app sends no requests, so it cannot see the home return; an alert then
needs a push from the home.

The connection owns one banner state, so every page and sheet shows the same banner,
below its own navigation bar. Sheets built on the shared sheet form, the server address
sheet, the model, avatar and date sheets, and the pushed Settings pages carry it. Share
sheets, the camera and full-screen media do not. A banner appears only after its reason
has held for 1.5 seconds and leaves only after 3 seconds, so a flapping network does not
move the page or repeat "Back online.". "Can’t reach" already waited for its failures, so
it shows at once. A new server address clears the outage and the
banner, so the new home never reads as back.

The two reasons other than no network need repeated failures that prove a sustained
loss of server contact. One try of the live connection counts as one failure, however many
screens wait for it. Definite network, host, and DNS failures need two attempts and five
foreground seconds after the first failure. "Tailscale is off" covers the app, so it needs
eight seconds, and the phone says nothing before that. Timeouts and lost connections need
three attempts and at least 45 foreground seconds from the first attempt. Existing
request timeouts can extend that wait. Background time does not establish an outage. A
return to the app starts a new try at once. "Can’t reach", "Tell me when it’s back" and the
"Tailscale is off" screen stay until the home answers. If Tailscale came or went in the
meantime, the new reason starts its own count at the first failed try.
The home's HTTP responses, including its errors, and live heartbeats clear it. A 502, 503
or 504 that the home did not write comes from Tailscale Serve, which stands before the home:
it counts as a failure, like a refused connection. The home writes its errors as JSON, so
the headers tell the two apart (`homeDidNotAnswer`). A home that stops or
starts says so in a 503, over HTTP or the live socket. Its notes are in one place
(`APIError.unavailable`). They are a lost connection for reads and actions, but still
contact. Each other 503 is a refusal and shows its text, for example "The selected machine
is unavailable." TLS and decode errors
retain their ordinary handling. Every failure looks at the phone's addresses again.
Failures while the phone has no network do not count. A short flap keeps the count, so a
home that is really down is still named. After an offline spell of 1.5 seconds or more,
an unconfirmed count starts afresh, because those failures were the network dropping.

Live updates can stop while the home still answers requests. After 20 seconds a banner says
"Live updates do not arrive. What you see can be out of date. The app tries again." It
leaves when they return. After an outage the 20 seconds start again.

A read that a lost connection failed says nothing on its own page: the banner gives the
reason. `ServerReadFailure` holds this one rule for every screen. It covers a dropped live
socket, a close by the home, for example at its restart, and an answer from the proxy, as
well as a failed web request. A bad certificate still shows: the socket and the web request
both give it as a certificate error, not as a drop. The rule covers notes only, not the evidence above
or what the outbox sends again. The page keeps its content, offers no second Try again, and
reads what failed again when the connection returns. A part that the person opened in a
chat says in plain words that it did not load. The line above the composer keeps the last
words that the home sent, and its clock continues. The full chat keeps the same status, its
ring and Stop. The line stays blank if the home has said nothing yet. "Current activity is unknown" is for a home that answers but does not know.

Under a banner the person keeps reading and writing. Saved Review cards, artifacts and
drafts stay, and reads earn credit as usual. Writes that the outbox cannot hold fail one
by one under the banner. Each error stays beside its control, in the same words
everywhere (`ServerActionFailure`): "Not done: can't reach Regular Staff." if the change
never left the phone, and "Not confirmed. It may be done." if its answer got lost or the
proxy answered in place of the home. Only the change itself decides this, never the read
after it. Nothing
sends by itself again. Continue offline on the Tailscale cover restores the same route and any open sheet. That choice lasts for the outage, including
a background return in the same app session. A real server response, a new server
address, or a fresh launch resets it. Reconnect attempts and outbox replay continue
under the cover. Covered content earns no read credit. The TestFlight update gate takes
precedence and offers no Continue offline action.

Five actions do harm or are refused when they come twice: restart a Worker, New
conversation, save a stage result, save a page block, and change a Reviewer. After a lost
answer, the next press first reads what the home recorded (`ConfirmedAction`). If the home
has it, the phone shows that result and sends nothing. If the check gets no answer, the
phone also sends nothing. A page keeps this with its unsaved edit. The other four keep it
only while the control is on screen.

Screen tests launch the app with `--connection-test-hooks` against the loopback stub.
The stub then counts as a Tailscale home, and the test turns the network path and the
Tailscale tunnel off and on with Darwin notifications (`ConnectionTestHooks`).
`--fake-tailscale-off` starts with the tunnel down. The hooks do nothing without a
loopback stub.

Successful reads publish before serial background cache writes. Bounded pending
work coalesces replacements by server and key. An identical response refreshes
its saved date only after five minutes. Cache errors remain separate from saved-work
errors. A failed save keeps its warning until that save works, its record is removed, or a message, answer or
decision takes its words into the outbox. Approval
preparation, the approval commit and background delivery writes run off the main
actor. Outbox mutations share one serialized transaction path for sequence
allocation, payload and metadata. Draft writes use the same lock as receipt
cleanup. A plain draft save does not wake saved-work observers.

Responses are bounded to 96 entries and 16 MiB across servers. A response larger
than the budget is not cached. Drafts and outgoing work are separate records and
are never removed by this eviction. The writer reads the sizes once for each launch
and then keeps them in memory, so a save does not read the other pages. The phone
keeps API answers out of the web cache of iOS. Everything is partitioned by server origin;
changing the server address cannot send one server's work to another server.

The store has one schema, in the `RegularStaffStore` folder. An update renames the
`PanelsPhoneStore` folder of an earlier build. At launch the app
deletes the older `PanelsPhone` folder with its store and recordings, so drafts and
unsent work from builds before this one are dropped once.

After a restart, iOS can start the app before the first unlock, for example for the
Review Live Activity. The settings and the store cannot be read then, and they look
empty. So `AppStart` first tries to open the store file and the settings file. While
iOS refuses one, the app makes nothing that reads or writes saved data, and shows only
the plain background. It opens as usual at the unlock, or when it comes to the screen.

Conversation text and Review notes are saved as
they change. A Review draft belongs to the exact ticket, field, proposal time and
revision. A failed local save is shown in the app; a send cannot clear its composer
until the outgoing work and the composer clear have committed together.

## Artifacts

An artifact that the phone opened keeps a saved copy. The copies are files in the
`Artifacts` folder beside the store, because the response budget is shared by every
screen. A copy holds Markdown, text, HTML, an image or a PDF of up to 10 MiB.
A saved text preview can hold only the first 256 KB. Share then needs a connection to get the whole file. An HTML
page's copy also holds the files that the page loaded from its own Ticket or Manager,
such as screenshots and style files. Video, audio, other files and larger files keep no
copy and are read each time. The HTML and the images of a proposal card are copies too. They
never change, so a card with a copy does not read them again.

The viewer draws the saved copy at once, then reads the file again. The server's ETag
answers 304 for an unchanged file; without one, the phone compares the bytes. Only a
changed file draws again, so the scroll position stays. A failed read keeps the copy with
no note. A file with no copy says that it did not load, with Try again. Until a read
succeeds, the next connection reads again.

An HTML page always tries the server first, as before: same origin, WebKit's own
streaming, redirects and downloads. A launch or a return to the app, while the app is still
connecting, is not offline. When the page finishes, the reader saves it and the images,
styles and scripts that it loaded from its own Ticket or Manager, off the main thread. A
file whose Content-Length is over the limit is not read, and a read with no such length
stops once it passes the limit. The copy opens only when the load
of the artifact's own page cannot reach the server, or at once while the app is
reconnecting. A failed link inside the page never switches to the copy. The copy loads
through the app's `regular-staff-artifact` scheme, with one host for each server. The first time, it copies what the page kept in
`localStorage` under the earlier `panels-artifact` scheme. That scheme
serves only saved files and forwards nothing, so any other request fails quietly. When the
app follows the server again, the same viewer loads the server's page, changed or not. A
file that the server no longer has leaves the copy. When the server no longer has the
artifact itself, its whole copy leaves, and the viewer says that the file is not available.

Known limits:

- The first save of an HTML page reads the page a second time, beside WebKit's own load.
- Files that a page loads after its load event, or that are missing from its resource-timing
  list, are not saved.
- Query strings are ignored, so the same file with different queries shares one copy.
- A file that a page no longer loads stays in its copy until eviction.
- On each return to following the server, a visible copy gives way to the server's page
  before that page is known to load. On a half-open connection, the ring shows until WebKit's
  load times out. After 30 seconds “No answer yet” takes its place, or “This file did not load”
  while the connection banner shows.

All copies stay under 256 MiB, and one page's copy never takes more. The copy opened least
recently leaves first, and a copy not opened for 30 days leaves. Copies are kept per server address. The file lists of a
Ticket and a Manager are saved responses, so their pages list the files offline.

## The outbox

Every message, approval, send-back, mark read, Review recording and ask answer goes
through one outbox. It saves the action first and shows it as done at once. It then
sends it while the app is in the foreground and again by itself: without limit while
the network is down or the home restarts, five times when the home itself answers 5xx,
408 or 429, then it fails. A message or an ask answer with a file whose connection drops or times out also fails
after five attempts ("the upload kept dropping"). If the home has no space for the file, it fails at once. An unreadable reply fails at once. Activation, a new item and a network
change wake it. After a failed attempt an item
waits 5 seconds, doubling up to 30; that delay lives only in memory, so a relaunch or
a regained network tries again at once. While the connection is lost, an item that did
not reach the home goes when the home answers one of the connection's tries, or after 30
seconds, because a try can hang. A 502 from Tailscale did not reach the home
(`homeDidNotAnswer`). None of this counts as an attempt. An item that the home answered
without settling keeps its own wait and its count. Outside the foreground nothing is sent,
except the one short attempt a [notification reply](NOTIFICATIONS.md) gets.

Each conversation owner (Chief, a Manager, a Ticket), ticket decision, draft and read
point is a lane. One request runs per lane, so an owner's messages and answers go out
in the order they were saved, from any screen, and at most two run per server.

An item is waiting (it looks done), sent, or failed. A waiting decision shows on its
Ticket page as "Approved", "Finished" for the one that ends the Ticket, or "Sent back",
with its note and files. The line below ends the wait: "Goes when you’re back online", "Goes when it’s back" or "Goes when it’s back on".
It shows and leaves with the banner for the same cause. Undo takes the decision back
until its first submit starts, also after a relaunch: the removal and the start of a
submit are transactions on the same item, and a receipt lookup is not a submit.
The Ticket's row and open stage show no review mark while its decision waits, and the
Review summary counts the waiting decisions at the bottom left. A recording is the one item
that cannot look done: its words come from the server, so it shows "saved" until
they arrive, and "transcribing" while its request is in flight. A message is sent
once home accepts it. A later refusal, from its transcript row or receipt, marks it
failed, so Try again works as for a refusal at send. A failed item leaves its lane, and the next item goes.

The app shows one state for each saved message and answer (`OutgoingStore.Summary.messageState`), and every
screen takes its sign, words and actions from it (`Undelivered`). A message that goes normally shows nothing.

- **It waits:** one line under the last waiting message, with the ending of the banner. It shows and leaves with the banner.
- **It sends a photo, video or file:** "Sending…" after 3 seconds.
- **Refused:** a red outline and a red sign. The round arrow sends it again with a new ID, and names the refused row, so
  the view folds it. The pencil is Edit, for a file that the agent or the home cannot take. The exclamation mark opens the
  menu, when it cannot go again. The menu holds the reason and the other actions. Edit puts the words and files in the
  box, after what the box holds. The words of a refused chat message stay in its bubble. Only Review gets them back in the box.
  They stay in the chat too when another message leaves that box. The same words from that box take the place of the refused message.
- **May have arrived:** the home said that it is not sure, or five tries got no clear answer. This is a saved fact
  (`deliveryUncertain`, `mayHaveReachedServer`) with no end date. It shows a gray question mark after one minute.
  The app never sends such a message by itself, and offers no Edit. Send again uses the same ID when the home did not
  answer, so the home drops a repeat. It uses a new ID when the home said that it is not sure, so the message can arrive
  twice, and the menu says so first. The original leaves in the same save.

A resend draws where the server records it, as on the web. When the app opens, when the connection returns and when the
home reports a change, the app asks the home once for the final result of messages from Review, of messages that may
have arrived and of messages that started a conversation (`Outbox.readOpenResults`). The home removes a conversation
when no agent took its first message. The message then stays in the chat as refused. A message that may have arrived counts as not delivered when the home has no record of it,
one minute after the last try. It leaves when it was withdrawn from the queue. There is no timer. A later receipt settles the message.

Edit on a queued message saves its words, its files and an edit ID on the phone (`QueuedMessageEdit`) before it asks the
home to remove the message. The box changes only after the home confirms. After a lost reply or a restart the app asks
again with the same edit ID.

- A refused approval or send-back comes back as the next card in Review with its
  reason, and its note and files are in the note box again. When a newer version replaced
  the proposal, the first card or Ticket page that opens with that version says so and takes
  the note, once, if its own box is empty. A refused note that no version can take is a card of
  its own: see [Review](Review.md). It has no end date. It ends when a version takes it, when
  the owner sends or dismisses it, or a day after the owner emptied its box. Until then no other
  box gets a copy of the note, and a version that takes it leaves the old box empty. A refused decision without a note
  shows only on a proposal that waits.
- A recording that cannot be transcribed shows a red mark and offers Retry.

Sent items expire after a day, and so do refused reads and ask answers, and refused
decisions without a note or with a note that a newer version took. A sent message keeps its day for a late refusal only. It draws in its
conversation until its row arrives or a receipt says that home recorded it. After that, the
conversation shows the server's row alone. The phone keeps each such message ID for two
days, longer than the outbox keeps the message, so a sent message never draws again by itself,
even when its row is outside the loaded window. Cleanup looks up expired entries and removes their index entries
and any remaining bodies in one transaction. Refused messages and recordings stay
until the person acts on them.

Reviewer-only and ceiling-only changes, backlog and the other Ticket actions call
the server directly and do not enter the outbox.

## Messages

A message keeps its sender message ID, timestamp, owner, conversation and the uploads of its
files. A lost connection or a lost response sends it again with the same ID, and the
server drops the repeat. This holds for a first message too: it has no conversation
ID, the server starts the conversation once, and a server test proves that for
Chief, Ticket and Manager. If that conversation is reset between attempts, the
repeat lands in the new one. Later messages that were never sent join the
conversation the first message created. A refused first message leaves no
conversation, so later messages start their own. Its start can also be refused after
home accepted it, so Try Again of a message saved without a conversation sends it
without one: it joins or starts the current conversation.

Before its first try, a resend asks the server for the row of the refused message and for
a lost saved session. It uses the answer only if the conversation of the refused message is
still the current one. If the home does not answer, the resend waits. After two timeouts with a
connection, it goes out without the row.

The server can hold a message, for example one that names a model, until the turn
ends. The conversation shows held messages above the composer with the server's
reason, Steer, Send now and removal.

## Photo, video and file attachments

Photos, videos and files save as files beside the phone store before they enter the outbox. Their
saved references are relative to that store, so a changed app-container path does
not break a queued file. A launch sweep removes copies that no saved draft or
outbox item names. Removing an attachment leaves its file until that sweep, so
another open composer can still use it. A file that finishes its preparation joins
the draft's saved list and each open view of that draft, so a later edit from
either view keeps it. Until then no draft names the file: if iOS ends the app, the
file is lost, and the User picks it again. Remove on a file in preparation stops its
load, and the message can leave without it.

Clips over 250 MiB receive a system 1080p export on the phone before upload.
An export that fails or remains too large stays on the attachment with its draft.

A cancelled or timed-out upload restarts from zero. If the saved file is gone,
the message fails at once without Try Again, and Edit brings back the rest of it. An upload still marked
`transferring` after a lost response is sent again. The final message and decision
keep their identities across these retries.

Older builds saved a photo or file inside the draft or message. The first launch moves each one
to a file, before the sweep. The file is complete on disk before one save changes the record, so
a stop leaves the old save, and the next launch tries it again. Three kinds of saved work keep their bytes
and go out exactly as saved, because the home can hold them already: a message that was tried with no clear reply, an
ask answer that was tried, and a decision. If the home refuses such a message, Try Again uses
an upload.

## Reads

Mark read, from a Review card or an open conversation, moves the read point on
screen at once. From a Review card it joins the outbox. An open conversation keeps
its newest point in memory and sends it at most once in ten seconds. When the person
leaves the chat or the app, the phone saves the point: as sent, or as waiting work if
the server does not have it yet. The point joins the outbox at once when a send
fails. If iOS stops the app before the person leaves, the phone does not have that
point, so with no connection the chat can show as unread again. Each conversation keeps one waiting read and one sent read, at the
highest point. A Review message card leaves at once and stays hidden until the
server's read point catches up; a newer message brings it back.

## Decisions

An approval or send-back freezes its command, with its note's pictures and files,
its operation ID and exact body bytes once, with the proposal's field, proposal id and
creation time. Before every submit it
checks its receipt. A receipt settles it: applied is done, refused restores the
proposal with the server's note. Only an explicit absence permits a submit, with the
same operation ID and frozen bytes. The server commits the decision and its receipt
in one transaction, or refuses it without changing the proposal. A receipt confirms
the recorded decision, not delivery to an agent's prompt. A decision note's words and
pictures clear only after an applied receipt, and only if they have not changed since.

The Outbox also stores the review plan from the approval screen, including stages with no Reviewer.
A retry sends the original plan. The server refuses a stale plan or proposal ID.
If an older app saved a shortcut without a plan, the phone checks its receipt first.
Without a receipt, the phone stops that shortcut and asks for a fresh decision.

## Ask answers

Chat and Review save answers in the same outbox. After a refusal or lost response
the phone checks the receipt first. A receipt means the server recorded the answer.
If a response was lost and there is no receipt, the phone tries the same operation
again. A refused answer to an open request waits for the owner.

When the request has closed, the phone can send a late text answer as one ordinary
message quoting the question and answer. Its ID comes from the original operation
to prevent duplicates. Permission decisions, declines and attached files never take this path.
A decline uses the same outbox. The entered answer stays until the server takes the decline.

## Voice recordings

Chat composers and Review notes share one voice recorder. A recording is saved to a
file with its outbox item before recording starts. Stopping, leaving the composer, or
switching homes keeps the audio. The outbox transcribes it on the server; the words
join the draft with one space and commit with the finished item before the file is
deleted. An offline timeout waits without limit; five timeouts while the server answers
other requests stop the recording with Retry. Explicit discard removes the audio.

## Chief and Manager pages

Chief and Manager pages retain accepted readings and unfinished text or manual commands while
the app runs. These edits use the holder page and measure APIs directly, outside the
outbox, and never replay by themselves. A failed manual write keeps its exact
request identity and payload for an explicit retry. Conflicts load the accepted
reading and require discarding the old edit before a new write. A failed page edit
keeps its captured revision; Retry save cannot overwrite a newer server page.
Messages from these pages go through their holder's conversation.

## Verification

Run `ios/scripts/test-offline.sh` for host tests. They cover cache eviction against
saved work, artifact copies by size, age and server, server separation, the shared composer clear, each kind landing once
across a lost connection, a lost response and a relaunch, mark read coalescing, the
ask answer receipt rule and the refused-message mark.

`REGULAR_STAFF_OFFLINE_OUTPUT=/absolute/evidence/path ios/scripts/test-offline-simulator.py`
runs the UI-test target against one localhost stub that can drop connections and
responses, then relaunches the app. It proves what host tests cannot: real controls,
process termination and the restored screen after relaunch. It runs on an already
booted lane under its lock, uses a separate test bundle, and never calls the live
Regular Staff server.

Open Tailscale queries the `tailscale://` scheme and opens it only when iOS reports a handler. That scheme is undocumented by Tailscale. Otherwise the action opens Tailscale’s App Store page, which offers Open when the app is installed.

## A home at a new address

The app keeps the address, server identity and highest move number together. A phone that
upgrades with an address alone can still open its saved work offline. It learns the identity
from an active answer at that address. A move hint alone opens the existing Connect question.

The original storage key stays with the verified home. A scan after a Mac rename can prove
the same identity at the same number. Automatic moves require a direct 503 from the saved
home and a strictly higher number at each next HTTPS origin, up to five. The identity check
sends no device header, cookie or work. A verified 426 saves the address and holds work for
the next build. A different identity cannot claim the original key.

A person can go back to an address that they left themselves, also when the later address had a
higher number. An address that announced a move needs a higher number again.

If the old address stops answering before the phone learns the new one, type the address or
scan the Add iPhone code again. A link alone cannot prove a rename.

The app opens the saved home immediately while it checks the address. A missing or foreign
answer leaves the local display in place. The phone sends no work to a different identity.
If an older phone receives a move announcement before it has learned the identity, Connect
keeps the original storage key only after the destination confirms the announced identity
and a higher move number. A failed identity check uses no send attempt.

A live socket that closes for restart goes through the connection owner's usual retry.
The next attempt checks the address before opening the socket. A moved response never
counts as contact. A verified move replaces the client and socket while the open chat,
Review position and page edits stay with the home. A write refused during the pause
uses no attempt. After an interrupted file transfer the phone asks the saved address
about a move. The next send checks the saved reservation and keeps the message ID.
