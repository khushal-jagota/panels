# Ticket lifecycle

A Ticket is one piece of work small enough to hand to a single AI Worker. It is the unit Regular Staff can stage, pause, approve, and come back to. Its lifecycle answers one product question for every piece of work: how far may this Worker go before a person has to look?

A new or changed Ticket title can have at most six words, split on spaces. Existing longer titles stay in place and do not prevent other edits.

## What a Ticket is made of

The server defines sender roles, workflows, navigation and page records in `server/shared/`. The web app reads the same definitions. Keep this folder safe to load in a browser. Only the server assigns Ticket status and group.

- **Its own workflow.** The Ticket holds its ordered stages, result fields, ownership, and guidance. Creation copies a [preset](worker-types.md) or accepts a custom workflow. Both can include review questions. The stages that the Ticket has not reached [can change](#change-the-stages-ahead).
- **Stage text.** Each stage before Done has one blank. Filling it, and having that fill settle, moves the Ticket one stage forward. Brief holds the intake: the original ask, its boundaries, and advice that should stay readable beside the later stages.
- **A Reviewer for each unfinished stage.** None accepts the proposal automatically. The User, the direct supervisor or [an agent](#an-agent-as-reviewer) can review it.
- **An assignment** to Chief or one ordinary Manager. This is who the work sits under.
- **A conversation**, the Worker's only input. Workers send ordinary messages to an explicit recipient, independent of the Reviewer. See [Conversations](conversations.md).
- **A launch setup**: backend, model, and reasoning, copied from a selected preset or explicitly chosen for custom work, and fixed once the conversation exists.
- **A machine**: the execution destination, chosen at creation and changed by an explicit move.
- **Blockers**, other Tickets that must be Done before this one may start a step.
- **A recap**, the Worker's short status for a person, and **artifacts**, the plans, documents, images, and prototypes the work produced.

A recap is 80 characters at most. The server refuses a recap that names an internal ID: a Ticket or Manager ID, a Git commit hash, or a UUID. The refusal is one line that says what to rewrite. Manager and Chief recaps follow the same rule. Recaps stored before the rule stay as they are, and an empty recap is always allowed.

The Ticket page shows one row per result on desktop and iPhone. The current row opens first.
The stage name opens or closes the row. On web and desktop, the left mark shows status. The right side shows Reviewer even when the row is closed. On an unfinished stage, a small face stands beside the name: the User, The Boss, the assigned Manager or the mark of an agent's tool. Select a Reviewer to change only that stage. The Review card has the same header. The window opens with the current Reviewer selected and focused. Choose another Reviewer to show **Change**.
Each completed result opens for review or correction.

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

A proposal waits briefly for a busy database before it changes the record. If that wait expires, the sender receives a retryable refusal. Regular Staff never repeats a proposal commit after an uncertain result.

After creation, only the Ticket’s Worker files proposals. The User, The Boss and the current Manager can decide them. An [agent](#an-agent-as-reviewer) decides only the review that waits for it. Only the proposal resolver records approved text and advances stages.

Approve advances one stage and keeps the remaining plan. The approval shortcut can choose the next review instead. It sets earlier unfinished stages to None and preserves all choices after the target. On web, desktop and iPhone, the shortcut lists only stages that can review. If no later stage has a Reviewer, Approve keeps the plan and asks nothing. In the CLI, No further review clears all later reviews. If the shortcut names no Reviewer, the one that the plan names for the chosen stage stays, or else the present one. On the final stage, acceptance completes the Ticket, so the button says Finish and the saved decision says who finished it. A later stage with no Reviewer still runs, so approval before it stays Approve.

Every new workflow starts at Brief. When a Worker creates a Ticket, it must supply a written Brief and request its review. The new Ticket defaults to the same supervisor. A Worker under a Manager can explicitly assign the Ticket to The Boss. The Worker must name the User, the new Worker’s supervisor or an agent as Reviewer of the Brief. An agent is never the default. Later stages keep the Reviewers set by the Worker type. The Brief identifies the source Ticket. The source conversation records the new Ticket. Until the Reviewer decides the Brief, even a direct message cannot start the new Worker.

Other creators can leave the Brief blank for the Worker to draft. They can set all Reviewers at creation. At least one stage must require review. The default requests review at every stage. A creation ceiling sets earlier stages to None and applies the same Reviewer from the chosen stage onward. A Reviewer or ceiling that the creator names replaces the Reviewers of the Worker type. A Worker names only who reviews its Brief, so the later stages keep them.

A Manager or The Boss gets the stage’s review questions with the proposal notice, even after a transfer. They require no answers. User Review omits them. When the User moves a review to a Manager, The Boss or an agent, a note can go with it, also before the proposal exists. Each line of the note joins those questions as “(from the User)”. The Worker does not see it. The note stays when that Reviewer sends the work back, and ends when the review moves or the stage is approved. It is part of the Ticket's own copy of the workflow.

Every stage, including a collaborative one, settles through a Worker proposal. A conversation reply never decides it. With **Send back**, a file alone can explain what to change. The Worker receives the file with the revision request. A [command stage](worker-steps.md#command-stages) takes text only and refuses files.

**A send back keeps the stage.** The old stage stays in the Ticket with its proposal, its note and the name of the person who sent it back. Nobody can edit it. A copy of the stage follows it with the next number, such as Implementation 2, and the same instructions and Reviewer. The Worker continues there. `repeats` on the copy names the first round. A review plan, a list filter or an old command that names the first round means the newest one. Later stages use the newest result. A Ticket keeps the rounds only from send backs after this release.

Regular Staff then copies each file of this Ticket that the old proposal links to, and the files of the note. The copies do not use the space for attachments. The decision does not wait for them, but the next step does, so the Worker cannot change a file first. If a file is missing or the disk is almost full, the send back still counts, and the old proposal names the file that has no copy. Files that a linked page or the HTML of a proposal links to are not copied. The iPhone app shows the note from its next build.

The browser, iPhone and CLI use `decide` for approval and send-back. In the browser and on iPhone, one tap on Approve is enough when no later stage has a Reviewer. The server rejects stale proposal IDs. When stages move, appear or disappear, the waiting proposal keeps its text and gets a new ID. The Reviewer must read the new order before deciding again. Each proposal gets a new ID, which changes once per handoff, even an automatic one. If Brief approval includes a new title, Regular Staff saves both changes together or leaves the title and proposal unchanged.

The `api_operations` table keeps commands and outcomes for the Ticket's lifetime. A retry with the same operation ID and command returns the saved result, even after a later rename or Stage advance.

Every stage has a shape, which says what its proposal can hold. A stage that names none has the shape **Anything**: text, pictures, films and live HTML in any mix. **Text only** takes words and Markdown links. Other shapes have several parts, such as a text, a number, images or HTML, and Anything can be one of them. The author of the stage sets the parts and how the card looks. One path files, checks, keeps, sends back and shows all of them.

The Worker files one text. A shape with several parts has a heading line above each part. One refusal names everything that is wrong, also each picture, film, piece of HTML and chart in a part that takes words only. After Send back, the Worker files only the parts that change. One text comes again as a whole.

In Anything, HTML stands straight in the text, and a file shows with an image line such as `![Name](artifacts/page.html)`, also inside a sentence, a list or a table. The home refuses a file only when the command looked for it and did not find it. An older command does not look for each one, so such a line then stays as it is. HTML in a code block stays code, a placeholder such as `<ticket-id>` stays text, and a link stays a link. A sentence that starts with a tag stays a sentence, and Markdown between two tags stays Markdown, unless a script or a style stands with it. No size is refused. The command packs the pictures, styles and scripts that a page names into the page, because a sealed page cannot load them. It names the files that did not go in: those that it did not find, and those of another owner.

Regular Staff keeps its own copy of everything that a proposal shows, and the saved text names the copies. So the proposal stays the same when the Worker changes a file or when the Ticket's folder is cleared. The copies leave with the next proposal that does not name them, or with the Ticket. The Ticket itself keeps the plain text of the proposal, so every other reader finds it in one place. One text of words alone keeps nothing beside the Ticket. The output of a command stage without a shape is a log, and nothing in it becomes a page.

A standard proposal can [compare two pictures](conversations.md#pictures-and-films) in Anything or in a part that accepts two images. The two image lines count as two pictures. A custom design still gets both originals.

Web Review reserves space for the proposal as soon as the card opens. Picture strips and films show their frames while the previews load. A custom design shows a skeleton with room for its pictures until the design reports its height. The browser remembers that height for the proposal. If the first estimate differs, the card adjusts once as the content appears.

The text shows first, with a skeleton in the place of each page. The pages load behind it, small ones first and one at a time. A page goes into its frame only when the User does not type, press or scroll for a moment, because a browser cannot split that work. A press on the open button puts a page ahead of the others and shows it in the file viewer, as a link to a file does. The page does not load again, so what the User did in it stays. A page that has no height yet gets 640 pixels, and a shorter one closes that space once. When the User closes a section, the page gives back the extra space after a short pause, even if the pointer stays over the card. The device keeps the height for the next time. A page that did not load shows **Try again**. HTML in a part of its own loads the same way. In iPhone chats and proposals, a live HTML card and the rows below it move together as its content grows or shrinks. A press holds the new height until the finger lifts. Reduce Motion skips the animation. A change above the reader keeps the visible text in place. It does not start a page during a scroll. In other text, such as a message, the app shows pictures and films after the words.

In the Worker's chat, a filed proposal is one folded line, such as "Proposed What Changes". A press opens it under the line, as it was filed. While that text waits, the note, Send back and Approve of the Ticket page stand under it. An old line stays and opens its old text, without the decisions. After a send back, its links open the copies of that round. The newest line of a stage opens the present files. Regular Staff makes no copy when the Worker files again before a decision. If a file has no copy, the old line names it and has no link to it. `GET /api/tickets/{ticket}/workspace/filed-proposals/{conversation}/{sequence}` answers all of this for one line, with the ID of the proposal if it still waits. The parts of a proposal show as its card while it waits and after it ended its stage. A replaced one shows as plain text, and a file that only it named can be gone. A line from before 26 December 2026 has no saved text and links to the Ticket. The iPhone app does the same, from its next build.

The HTML of a proposal, and a page that it links to, can ask the User for answers in a form marked `<form data-answers>`. Leave choices blank and give recommendations in words. After the User first interacts with the form, a preset in a field that a script adds counts as an answer. The answers that go with the decision stand in the note box as one [tile](conversations.md#answers-that-go-to-an-agent), beside the files. Approve and Send back both write them under the note, one line for each field, so the Worker reads them with the decision. Changed answers are enough for Send back, without a note. Before the decision they stay on the device, for this proposal only. The rule that each Worker gets for its Stage says how to write such a form.

The web draws one text as the text itself, and several parts as a card, in Review and on the Ticket page. Each kind of part has a standard look, and the author can arrange the parts or write a design as HTML. HTML from a Worker or an author runs in a sealed frame on the card. It is live, but it cannot read or change anything in Panels, and only a press of a person opens a link from it. Web links, files and pages open as in chat, including a tryout on another port. A [closed page](conversations.md#the-modes-of-an-agent-program) also opens links with one press. HTML that does not answer goes off the card, and the rest stays usable. A person edits a finished result in the card: the words of a text, a number, a choice or a table cell change where they stand, one part for each save, with the same checks. The pictures of a text stay in their row, and a link opens with one press. Pictures, files and HTML parts stay as they are, and an HTML part says that it is from before the edit. A card with the author's own HTML is read only. The iPhone app draws the same card, and edits the result as its text. The read of one Ticket sends the User's app the card of the waiting proposal, and no list does. An agent that reviews sees the same card with `staff ticket preview`, which saves a web and a phone image. Like `staff page preview`, it needs a Playwright Chromium on its machine.

In web Review, custom designs start with small copies of still JPEG, PNG and WebP pictures of at least 200 KiB. The frame gets the bytes. A larger slot or a press uses the original. The home keeps transparency in PNG copies and sizes them for two pixels per point at the standard card heights. Animated pictures keep the original. The home shares the preview cache with picture strips. It keeps up to 64 versions and makes at most two copies at a time. After the open card loads, Review can prepare up to three pictures of the next strip or six for a design that waits for the full set. It reads two copies at a time at low priority and starts no more pairs after 512 KiB. A change of card cancels unfinished reads.

### A card that the Worker designs

A stage without parts and without a design has no look of its own, in a saved Worker type and in a custom workflow. If the User reviews it, the step tells the Worker to write text first, to add HTML only if words are not enough, and to keep the card under three phone screens. The Worker can draw a card to put each picture after its sentence. For another Reviewer, or for none, the step does not ask for a design, but the Worker can still file one. A stage whose author gave it parts or a design keeps that look. With the design `{"by": "worker"}`, the step always gives this guidance. The rule is `asks_worker_to_design` in `server/tickets/logic/proposal_parts/contracts.ts`, and it counts when a step starts.

`staff ticket propose --card FILE` files the text together with the parts and the design. `staff structure schema --for proposal` prints the steps, and `staff structure preview` draws the card with the real text and reports its height in phone screens before anything is filed. Without `--input-json`, it shows the text in the standard look, and it does not wait for input. A text without a card gets the standard look.

The design and the parts stay on that round of the stage in the Ticket's own workflow, so every reader finds them where a design of an author stands. Nothing changes in the Worker type. After Send back, the next round starts with the same card. New parts need the whole text again. One text without headings takes the place of the parts.

The home refuses a text in parts when the stage has no parts and no card came with it. Some Tickets hold such a text from before that rule. Every reader gets it with headings in place of the `===` lines, from `without_part_marks`. The stored text stays as it is.

The home refuses a design that does not show a filled part, because the Reviewer would not see it. The refusal says what to write. A table, pictures and items need their section or `<part>`. The section must show each column that has words, and each caption, and the `alt` of a picture does not show it. A mark in a comment or in a section that stays closed does not count. The home checks the HTML, not the picture, so it does not see a part that CSS hides. HTML that does not run gives the standard look, as for any design.

Each settled stage records who approved it or whether Panels accepted it automatically. An edit of settled text sends the text it replaces, and the core refuses it if the field changed since. Editing the text clears that approval.

## Change the stages ahead

The User asks a Manager or The Boss for a new stage, or to drop one. They add and remove stages with `ticket edit`, on that Ticket only. Finished stages, the current stage and Done stay as they are. A new stage can be anything that a stage of a new Ticket can be. A stage that is removed and added again in one edit moves or changes, and keeps the settings that the edit does not name. The Ticket page shows the stages as they are now.

The direct supervisor reviews a new stage, unless the edit names someone else. The review of a removed stage moves to the next stage. It goes to the current stage if no other is left. A review by the User replaces another Reviewer there.

Regular Staff adds stages itself [after a command fails](worker-steps.md#after-a-fail), if the stage says so.

The Worker cannot change its own stages. Its guide sends such a request to its supervisor. It hears of a change [with the next message](worker-steps.md#when-the-stages-change).

## The core door

Every change to a Ticket goes through `apply()` in one SQLite transaction: create, propose, decide, edit, backlog, block, move, restart, the step and recovery outcomes, the Worker setup that a machine reports, and the startup integrity audit. The writers behind it live in `server/tickets/data/`. A test refuses any other production file that writes a Ticket table or imports a write function. Records of other systems keyed by a Ticket, its workspace and artifact links, are the named exceptions. A proposal body passes the sync checks inside `apply(propose)`; a failed check files nothing and tells the Worker why.

After each writer, `apply()` hands a change list to its observers, in order, in the same transaction. The list names the intent, every Ticket it changed and the time, and holds each Ticket as stored before and after the write. Each intent names its own Tickets. A write that also changes another Ticket, such as a blocker that reaches Done or is deleted, adds that Ticket. The observers are attention, [needs](needs.md), the Ticket workspace's cleanup clock and field revisions, conversation history, Signal sources, artifact links, navigation, and the revision that an open Ticket page reads. No writer calls them, and a screen sees what they keep with the write. A saved Ticket that no longer loads keeps the needs and attention it had until it loads again. No SQLite trigger sits on a Ticket table. The turn rules control who can start a turn and which changes stop one.

## Reviewers and assignment

The assignment identifies the Manager or The Boss responsible for the Ticket. The first stage with a Reviewer from the current stage onward gives the next review. Paired stages still require User participation, even with None.

Only a pending proposal requests review. The User sees it in [Review](review.md). The Manager or The Boss receives a request in the conversation. A transfer keeps the proposal and changes its revision. A row edit cannot skip a pending proposal. After reassignment the User takes each ineligible review unless the move specifies a replacement. See [Who may act](authority.md).

## An agent as Reviewer

An agent that did not do the work can review a stage. The choice names a backend, an account, a model and a reasoning level. A new review or repair stage without the account cannot start. At upgrade, a review in progress keeps its conversation account. Other saved reviews, including repair stages and Worker types, keep the account they used at upgrade. Everyone who can choose a Reviewer can choose an agent, and there is no default one. A [Worker type](worker-types.md) can also name one for a stage.

When the proposal waits, the mover starts the agent in its own conversation, on the Ticket's machine and in the Ticket's folder. The first message holds the instructions of the stage, the proposal, the review questions and the note. The agent can read what it wants. It must change nothing, but only the message says so. Each proposal gets a new agent, so an agent never judges its own earlier advice. There is no limit on the rounds.

The agent has three commands: approve, send back, and `staff ticket move-review` to the User or the supervisor. Each one works only while the review waits for that agent. If the agent cannot start, fails, asks a question or ends its turn without a decision, the review moves to the Ticket's supervisor with the reason and the note. An unexpected start error gets five tries. While the machine is away, or its code is too old to start such an agent, the review waits, as a stage does. After a server restart, the agent gets the review again.

While an agent reviews, the Ticket stays under **With staff** and out of [Review](review.md). The stage says, for example, “Opus 5.6 review”, and later “Approved by Opus 5.6” or “Sent back by Opus 5.6”. A link on the stage opens the conversation, read-only.

## How status is read

The Needs your answer group includes tool requests. For a tool request, the Ticket, sidebar and alert say Needs your permission. The server still sends the label Needs User permission, because the released iPhone app finds a permission request by that exact text. The server uses the question that the conversation shows. A Worker at rest says Idle. The sidebar and Manager page say Stuck. Only a failed turn in chat says That didn’t work.

The server puts Errored after all groups waiting on the User, then Needs Manager review, Staff owned, Empty, Blocked, Backlogged and Done. The CLI sorts before it divides the list into pages. Lists default to 30 rows.

Saved approvals and sender labels keep their original values. Screens and search show User and The Boss. Completion and failed delivery notices quote up to 160 characters, including the final ellipsis.

The server derives status from the open Step Attempt, proposals and blockers. A proposal with no open blocker takes precedence over an error. When a blocker clears, the proposal returns to Review, the sidebar and notifications.

**Needs your review** identifies proposals for the User. **Needs Manager review** includes proposals for The Boss. The Ticket names its actual Reviewer. Tool requests say **Needs your permission**.

**With staff** describes who handles a Stage. A Worker can be idle between turns. The `staff` command keeps other words for agents, such as Worker owned and Needs User review, because “your” would mean the agent. `agent_status_words.ts` holds them. The API still uses `agent_owned`. Older receipts can contain `agent`.

The server also decides where each Ticket stands: its group, its need word, who holds a parked proposal, and the Worker state. One rule in `server/tickets/logic/status_presentation.ts` decides this from the status, the Stage and the conversation's facts. The sidebar, the Manager and Boss pages, the Ticket page, Review, the iPhone and the command line show what it decides, and none decides again.

A completed Ticket counts once under Done, even if it still has a pause. Only unfinished Tickets count as Backlogged. A broken record counts as active.

For active Tickets, the server checks blockers first, then record errors, User reviews, questions, With you Stages, Manager reviews, failed turns and Worker activity. A parked proposal outranks a running or failed turn, so a row moves once when its Worker files. A Ticket that is ready for its next step stands in With staff, because the wakeup system starts that step. It never reads as Empty between Stages. If its machine is away, its row says that it waits for that machine.

When a busy Worker needs permission, the Ticket heading and sidebar preview both show who must answer.

The Manager and Boss pages show active Tickets with unfinished blockers under **Blocked**, even at Brief. The CLI reports **Blocked** as their need. The sidebar hides them. Assignment and approval alerts pause. [Review](review.md) holds their proposals and unread messages until the last blocker clears. Explicit requests still need an answer. Blocking leaves the current turn, its spinner and the activity count alone.

The navigation index stores each Ticket's derived status with its other facts, in the same transaction as each write. Ticket and Manager list reads take status from there instead of deriving it again for every Ticket. See [Live screens](live-updates.md).

Ticket search finds any part of a word, in small or capital letters, in the title, recap, stage texts and waiting proposal. A text index holds these. SQLite changes it in the same transaction as the Ticket, so it cannot miss a write. A search under three characters, over 200 characters, or with a line break reads the text of the listed Tickets instead.

Lists and the command line also give each Ticket one need word: what it waits on, and from whom. A paused or completed Ticket never counts as waiting on anyone. See [the command line](cli.md).

A parked proposal remains actionable even if an older attempt is errored. An errored attempt stops automatic progress until the Worker [takes another turn](worker-steps.md) or somebody restarts it. A restart first kills the Ticket's conversation. After a successful kill, it unlinks the conversation, opens a new attempt, and starts a fresh step. The attempt does not determine whether a restart can proceed. A revision also starts in a fresh conversation. Its undelivered decision notes carry over. The old conversation stays readable with `staff ticket history --previous`. The automatic loop can start the fresh step before the restart does. The restart then reports the new Worker as started, or as still starting. A start can also wait for its machine. The restart then says that the Worker has not started yet.

If new launch settings fail after the old Worker ends, restart clears its old link and marks the attempt errored when the database permits cleanup. The settings error remains visible. The Ticket stays stopped until an explicit restart, so old launch settings cannot start another Worker automatically.

If cleanup cannot establish that the old Worker ended, restart retains the conversation link and launch settings and marks the attempt errored. The cleanup reason stays visible. A failed restart reopens message admission, while unresolved cleanup still blocks a replacement Worker. Use Recheck cleanup before another restart. A Paired Stage refuses a restart unless there is failed decision feedback and the user explicitly confirms retrying it. That confirmed restart stops the conversation and retries the feedback. A Ticket on another machine refuses while that machine is away, because the kill cannot reach it.

## Backlog and delete

Backlog pauses the next automatic Worker step. After work stops, the machine can clear the [private build cache](environments.md#ticket-scratch). The stage, any parked proposal, the conversation, and the artifacts stay. Approvals still work, and a turn already running keeps running. The owner, Chief and current Manager can still reach a backlogged Ticket. A message from anyone else is refused with its reason, and a sender whose message was already accepted hears that it did not arrive. Resume clears the pause and restores eligibility under the ordinary checks. A Manager's counts by need put deferred children in their own backlog count. Their direct records retain the proposal and conversation facts.

Tickets come from the owner, Chief, or Managers. If a Manager omits the assignment, the Ticket goes to that Manager. If the owner or Chief omits it, the Ticket goes to the Chief.

A [Manager schedule](managers.md#schedules) saves the Ticket definition, including the workflow, Reviewer choices and launch settings. Preset changes leave this copy intact. At the due time, Panels creates a fresh Ticket with the same authority and checks as direct creation. The Manager needs no turn. The core decides when the Worker can start.

An open Ticket from the same schedule skips the next run, even in the backlog. A deleted or Done Ticket frees the next run. Changes to a schedule affect future Tickets only.

The owner can delete a Ticket from its ••• menu on the web or iPhone. The web sidebar also offers Delete Worker on right-click. On iPhone, a confirmed deletion returns to the previous screen. The command line and API also allow the Chief and the Ticket’s Manager to delete it. Transfer or delete its measure sources first.

The prompt names the Ticket and any other Tickets that will lose a block. Those Tickets stay and can start if all other checks pass. A delete goes ahead whatever the Worker is doing. It ends the Worker by force and waits 10 seconds at most. The Ticket then goes, also when the Worker did not stop yet. Such a Worker [can do nothing more in Panels](managers.md#archive-restore-and-delete), and its stop goes on in the background. A command that still runs stops too. A restart or a move still needs the proof that the old Worker ended, because a new one starts after it. After a lost reply, the app checks the result without another delete request.

Deletion permanently removes the Ticket and its proposals. The [next safe cleanup](environments.md#ticket-scratch) clears the folder except for logs. This includes artifacts and unpublished work, without the seven-day wait. Conversation history and code on the remote survive.

## Where the Worker runs

The destination defaults to the home. At creation, move, and launch, the machine’s latest report must list the selected provider. A new machine must connect first. Regular Staff checks the model separately. If a machine that reported support is away, the Ticket waits for that machine.

The User, The Boss or current Manager can move a Ticket to another registered machine. The source must prove that the old agent stopped and that repository work is clean, with every commit already on origin. Every local branch counts, whatever its name. The head of a pull request also counts as on origin, because GitHub keeps it after the branch is deleted. It must also finish sending the Ticket's files. The new machine then brings the artifacts and logs from the home before the Worker starts ([how files move](executor.md#files-of-a-moved-ticket)). This applies to each repository of the Ticket. An untouched Ticket can move even when its branch does not exist on origin. A fresh conversation starts from the same Ticket record, branch, and exact source revision. If cleanup already took the checkout, the old machine gives the branch and commit that it recorded, unless the home knows a later move. The Ticket's own branch on origin comes first. If it is gone, for example after its merge, the checkout starts again from the starting branch. If the old machine cannot reach origin, the move goes on from what the home knows. The first message to the Worker says where the checkout starts and what nobody could check. The stage, proposal, review plan, assignment and backlog state stay. Private agent memory does not transfer. Settings → Machines edits its name, icon, and color. These display edits never move work. The browser and iPhone show the stored machine name on work and conversation surfaces. A rename follows the shared machines read. Older or unmatched records retain their locale label. The Chief and Managers record their own machine. See [Managers](managers.md).

A Ticket also leaves a machine that [a person called gone](executor.md#removing-a-machine). That is the one move without a proof from the old machine.

The browser accepts a move before it completes. Regular Staff stores its progress, so the owner can leave and return. The move dialog shows five phases for one piece of work, or one row per item for Move everything, with a clock in tenths of a second. It draws each time from the phases the server recorded, and it ends in a finish mark. A refusal or startup failure shows its reason and a next step. A finished move shows once, then the dialog opens idle again. A move that left files behind stays on the page button until the dialog closes. The page button shows the move while the dialog is closed. A server interruption ends the progress with an explicit failure rather than replaying a partial move. The command line keeps its final-result response.

Creation takes only `machine_id`. Each Ticket also stores a `locale`, derived from its machine: `vps` for the home and `external` for any other machine. Ticket detail and navigation report the stored locale. The owner registers extra destinations in Settings → Machines. See [Extra machines](executor.md).

## Where it shows up

Outside web links in editable text open in a new browser tab, or the default browser in the desktop app. Artifact links open in the viewer.

The Ticket page shows blockers, steps, artifacts and the conversation. The current step opens first. Each step opens independently and shows its text and any applicable controls. When a proposal arrives, changes or leaves, the step adjusts its height smoothly.

The Artifacts row starts closed on each visit. Its count includes files in folders. A site with an index counts as one file. Open the row to see the files. Select a file to preview it in place. A second preview replaces the first.

The Workspace rail and each Manager page list Tickets by the attention they need. Creation happens from the command line, the API, or by asking Chief or a Manager. The browser has no new-Ticket form. A new Ticket starts from a preset or custom stages, and its stages belong to that Ticket.

## Decisions that shape it

- **Each stage has its own review choice.** A person decides, Ticket by Ticket and gate by gate, how much the Worker may do alone.
- **One door changes a Ticket.** `apply()` is the only way in, and the resolver behind it moves the Ticket through its saved stages. A preset amendment never moves an existing Ticket.
- **Status is derived, not stored.** The open attempt, a parked proposal, and live blockers are enough to say what a Ticket is doing.
- **Holding a review is not authority.** The Reviewer identifies who receives the request. It grants no private approval route, and a Worker, which stands above nothing, can never decide its own proposal. The one exception is an agent Reviewer, whose only right is the review that waits for it.

## Code

- `server/tickets/core/apply.ts`: the door. `server/tickets/core/decide.ts`: the decide command.
- `server/tickets/data/`: the writers behind the door, and the Ticket reads.
- `server/tickets/logic/rules/`: the rules module. `stages.ts` holds the stage order, `stage_changes.ts` adds and removes stages, `review_plan.ts` holds the stage choices and `review.ts` checks the shortcut, `decisions.ts` holds the resolver, `blockers.ts` the blocker rules, `proposal_checks.ts` the sync checks of the text, `workflow.ts` what makes a workflow valid, and `turns.ts` the turn rules.
- `server/tickets/logic/proposal_parts/`: the shapes, the text format, the checks and the plain text of a proposal. `content.ts` is the one place that finds HTML, pictures, films and charts in a text. `server/tickets/data/filed_texts.ts` keeps what a proposal holds, and `server/tickets/proposal_files.ts` keeps the files. `web/src/components/proposalCard/` draws the card, and its sealed frame is in `web/src/lib/proposalCard/frame.ts`. `frameParts.css` and `fold.css` there draw the basic parts of HTML with tokens of the app only, so a change in `assets/tokens.css` changes the app and the HTML together. `frameNames.json` holds the color names that a writer can use. A file that opens alone gets the same names from `server/files/sealed_page.ts`. The iPhone app reads the same color names, tokens and style files. Whole pages get only the color names on both platforms. `web/src/lib/proposalCard/htmlQueue.ts` holds the order in which live HTML loads.
- `web/src/routes/TicketRoute.svelte` and `web/src/components/WorkerProposalCard.svelte`: the Ticket page and its gate.

A Ticket can name a remote starting branch for a new checkout. That branch is the default pull request target unless the Ticket explicitly names another target. Existing checkouts do not switch when the choice changes.

A Ticket can work in [several repositories](projects.md#repositories-of-a-project) of its Project. `repositories` in `staff ticket create` names the ones that it needs beside those that every Ticket gets. The Code row of the Ticket page shows each repository with its pull requests and its files that are not pushed, and "Add" gives the Ticket one more. The home asks the machine when the page opens and when the Ticket changes, at most every 15 seconds. The machine finds the pull requests on GitHub by the branch name of the Ticket.

_Last verified: 2026-12-22._
