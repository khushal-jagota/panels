# Managers and Chief

A Manager is an agent that holds one direction and the Tickets that serve it. It exists so a line of work has a stable home and a supervisor: someone who commissions Workers, reads their results, decides the proposals addressed to it, and keeps a short status a person can read. Chief is the top-level agent above all of them.

## What a Manager is made of

A new title can have up to four words. An existing longer title stays valid until the title changes.

- **What it is for**: a section at the top of its own `CLAUDE.md` and `AGENTS.md`, in the words of the User. The Manager keeps it current.
- **A recap**: the current status line. Each new recap replaces the old one. The server refuses a recap that is longer than 80 characters or that names an internal ID. See [Tickets](tickets.md).
- **A page document**: the overview that the Manager keeps for the owner, with text, checklists, charts, layouts, Tickets, and an optional headline.
- **An optional project.** New Tickets of the Manager start with it. A Manager hired from the [list](#packages) has none. Without a project, the Manager names one on each Ticket, or its Worker gets no code. See [Projects](projects.md#how-work-is-classified).
- **Child Tickets**: the Tickets assigned to it.
- **Artifacts** and **its own conversation**, on the ordinary [conversation system](conversations.md).
- **A launch setup**: the backend, model, and reasoning its conversation uses.
- **An avatar** combines a colour, a felt character and a pair of eyes. The owner and Chief can change all three together. The server stores each Manager’s defaults at creation. It chooses the least used character and eyes. It assigns the first of the 14 colours, in picker order, that no active Manager or Chief uses. Four colours are retired: the server treats Violet and Magenta as Purple, Rose as Pink, and Azure as Blue, in choices and defaults. If all colours are in use, it chooses the least shared one. Managers can share a colour. Changes to a Project or another Manager leave these defaults alone. Reset restores them. The avatar leads the Manager's name in the sidebar, its hover card, its page title and the top line of its Tickets and Review cards. The title avatar opens the editor, whose draft shows everywhere until Done saves it or Cancel restores the saved one. `GET /api/avatars` reads every avatar and its colour, and `PATCH /api/managers/<id>` with `avatar` and `colour` sets or clears the choices. `black_and_white` is a separate setting of a Manager, off by default. It draws the character in charcoal and white and leaves the colour alone. A patch without it keeps the saved value. An avatar edit leaves the Manager's `updated_at` alone. The web app draws and moves avatars in `web/src/lib/avatars/`: `felt.ts` paints a pose, and `motion.ts` alone owns the timing. The iPhone app paints the same artwork, still and always in colour, in `ios/RegularStaff/Features/Avatars/`: in the sidebar, the Settled list, the page titles and the Ticket top line. Its editor is a sheet. It has no hover card, and its Review names no owner, so neither shows an avatar.

The sidebar follows one saved Manager order across web, desktop, and iPhone. The owner or Chief can move a Manager with `staff manager order <MANAGER_ID> --before <MANAGER_ID>` or `--after <MANAGER_ID>`. A Manager that enters the sidebar goes last: a new one, one that is reopened from Settled, and one that is restored from the archive. Each keeps its place until someone moves it or it leaves the sidebar. Chief stays above Managers, and the Settled list keeps its recent-first order.

## Manager identity

Each Manager conversation and the Chief run through the machine code of their machine, as Tickets do. At install that machine is the server's machine, and a new conversation keeps the machine of the one it replaces. Each child receives its own credential from that machine code. `REGULAR_STAFF_ACTOR=manager` and `REGULAR_STAFF_MANAGER_ID` describe its role and workspace, but do not establish authority. The server resolves the Manager from its canonical conversation association. The CLI sends each request through machine code automatically, including through `staff api` for an operation without a dedicated command.

A Manager's home is its files folder on its machine. Each new Manager conversation sets it up the same way as a Ticket folder: a `logs/` folder where the Manager notes problems, a `rules/` folder for how this Manager works, and a CLAUDE.md and an AGENTS.md. The two files hold the same short map: that the Manager's job is in the `panels-manager` skill, what to read at the start and after a summary, which machines there are, and where things go in the home. A new home starts with ten general rules in `rules/start-rules.md`. The User does not set up how a Manager works: a new Manager asks at most three easy questions, or the questions it came with, and learns the rest as it goes. The home of The Boss also gets three files there about the User: how they like to work, what matters now, and their taste. The Boss fills them from what the User says, and tells a Manager the points that matter for its work. A home that already has a CLAUDE.md or an AGENTS.md gets no rules (`server/agent_homes/`). The Manager's start prompt says only to load the skills, and where the repositories are. Regular Staff writes each of these only when it is missing, and never changes it after that, except for the [request for problem lists](environments.md#ticket-scratch) and one section at the top, "The frame". The creator of a Manager gives that text with `--frame-file`. A Manager from before this section gets its old goal there. The server holds the text in `managers.unwritten_frame` and sends it with each start, until the machine code says that it is in the files. So a Manager that is archived, away or on older machine code gets it later. A second try after a failed start does not write it twice. The home is the Manager's own, and the Manager keeps its router current. Regular Staff publishes Manager files under `/files/managers/`. Existing links still open. The Chief's home has its own [read-only address](conversations.md). Historical migration backfills remain isolated from current navigation writes.

If a person saved [starting files](starting-files.md) for Managers or The Boss, a new home starts with those files and not with the texts of the program.

Manager IDs begin with `m_`. An upgrade from the preparation release replaces the old IDs and moves the served folders. Regular Staff resolves old API and file addresses to the current Manager before it checks access. The same Manager receives the action. The prepared installer restores the original folders and database if the trial fails.

## Chief

Chief is the special case. It is a global principal that stands above everything, with its own retained conversation and settings. Tickets can be assigned to Chief directly. The Boss is one fixed row in the `managers` table, with the ID `chief`. Its page, recap, avatar, model settings and Tickets are stored as those of a Manager. It has no project, and no list of Managers shows it. Nobody can settle, archive or delete it, and the database refuses that too. Its authority does not come from this row. It comes from [who the caller is](authority.md). Its default avatar is a steel Centurion. The Chief chooses from the same 14 colours as a Manager. The User and The Boss can change it through `PATCH /api/managers/chief`.

The web app, Mac app, iPhone app and `staff` use `/api/managers/chief` for The Boss. A patch sets the recap or avatar. The page and its readings use `/page` and `/page/readings`. Every agent can read this page. Only the User and The Boss can edit it. A Manager page stays private to that Manager, the User and The Boss. Settings use `/settings`, `/launch-defaults` and `/skill`.

The chat uses `/conversation` and its `/start-values`, `/send` and `/reset` actions. The recipient stays `chief`. An existing chat of The Boss keeps its model when the default changes. A Manager takes the new model on the next message. The Boss can change its backend with an existing chat. A Manager cannot.

The owner or Chief can move a Manager or the Chief to another registered machine. The same [move rule](tickets.md#where-the-worker-runs) requires pushed work and proof that the old agent stopped. A fresh conversation reads the current record there. The agent keeps its identity and responsibilities. [Its whole home folder](executor.md#the-home-of-a-moved-manager-or-chief) goes with it. The private session of its backend stays on the old machine.

## What a Manager does

A Manager acts through the same routes as everyone else. It has no private API. [Authority](authority.md) limits it to its own record and its current children. It can create child Tickets, approve or send back their proposals, message them, delete them, and restart a Worker that errored. It can move a Ticket to a different machine or hand it to another Manager or the Chief. A handoff ends its authority over the Ticket.

The Manager can edit its own page directly. A captured document revision protects an edit from replacing newer content. Artifacts hold supporting files. Neither replaces a page document.

<a id="packages"></a>

## Hire a Manager

A ready Manager comes with a name, a look, instructions, its questions for a new person, and its [types of Ticket](worker-types.md). It can also bring connections and [scheduled scripts](watches.md). The User sees each job, the services that can do it and the full source before Hire. Hire works with missing connections. The home asks about missing required jobs and scripts after the first message. Scripts start off. The User can read and switch them on in the chat or on the page. A script can open files and use the internet.

- **Hire** saves the types, creates the Manager without a project and writes its instructions in its home. Its two sentences, how it works and what it is responsible for, become what the new Manager is for. The new Manager speaks first, through the [mover](needs.md). Then it is an ordinary Manager and gets no updates. A person's own type keeps its name, and the new one gets another. The model is a suggestion. A ready Manager cannot hold a [command stage](worker-steps.md#command-stages).
- **Let others hire your Manager** starts when the User tells a Manager to prepare a draft for others to hire. `staff manager ready guide` tells it how. The first draft puts its card in the chat, and the card and its page then show each later draft. The User publishes the draft on that page. The Boss can also publish it, with `staff manager ready publish`.

```
 official ready Managers (in the release) ─────┐
                                              ▼
 author's Manager ─► draft ─► User publishes ─► list service ─► Settings and website
```

In the draft, mark each connection **Needed** or **Optional**, or remove it. Select **or another…** to offer a choice of services. If a script lacks support for a service, ask the Manager to add it or open the script and select **Leave out**. The draft keeps the code so you can select **Put back** later. Publish checks the services that each script lists. Only a test with an account can show that the code works.

A home reads the public list and allows publishing by default. To use only official ready Managers and disable publishing, set `REGULAR_STAFF_PACKAGE_LIST_URL` to an empty string. Test mode uses only official ready Managers unless a list address is set.

The list service at `packages.regularstaff.com` holds ready Managers published by other people. An author needs no account. The official ready Managers also ship in each release, so a home can hire them when the service is away. Only that shipped list gives the official mark. Coding is the first one (`server/packages/coding/`). The key that lets a home publish again is in the database. After the User removes a listing, its author cannot publish it again.

Settings → Hire a Manager shows the official ready Managers first, then the search and all others. The page of a ready Manager holds all its text, so a person can read it before Hire. Text that Markdown would hide, and each picture, shows there as its source (`web/src/lib/packages/wholeText.ts`). A ready Manager cannot hold a character that nobody can see. Hire on that page installs only the text that the page showed. For a stage with proposal parts, Proposal shows a read-only sample card. Open Worker instructions to see the exact filing instructions and all part and layout labels. The public website shows the same text. Hire checks the ready Manager again after it renames a type. The list is read again when that page opens. `PackageCard.svelte` in `web/src/components/packages/` works alone, so other places can show it too.

## Schedules

In Settings, Schedules, the User can see reminders, Worker starts, [scripts](watches.md) and [chart updates](measures.md) together. The User can change a time, see the last result and check cost, or pause a schedule. Only the User or The Boss can reverse a User pause. A time change keeps the switch as it was.

A Manager or The Boss can schedule a note to itself or start a [Worker](tickets.md) directly. Each controls its own schedules through the API or [command line](cli.md). A plain reminder uses no script or model. Normal permissions and reviews apply to any work that starts.

A scheduled Worker keeps its account when the program default changes. The schedule also keeps the accounts of agent Reviewers, including those for repairs. The update fills old blanks with the account in use on the scheduled machine. If an account is missing, the run fails and the supervisor gets the reason.

A schedule runs once or at selected local times every day or on selected weekdays. The time zone follows local clock changes. A missing time moves forward by the clock change. A repeated time runs once, at its first occurrence.

The clock records each result and the next time together. After downtime it takes only the latest missed run per schedule. Each schedule keeps only its latest undelivered wake and its latest undelivered failure notice. The [mover](needs.md) delivers the note or a failure notice. For a conditional wake, a script can check idle work or a connected account before sending a finding. Scripts run separately so a slow check keeps the clock free. The script can remember what it reported and stop on success.

An edit applies after the latest due run. A time change keeps a waiting note. If the note changes before delivery, the run shows as skipped.

The schedule list and details show when a Manager must be unsettled or restored. A settled or archived Manager skips its runs and any wake that still awaits delivery. On return, each repeat resumes at its next normal time. A missed one-time run shows its scheduled time and the reason for the skip. Delete removes its schedules. Existing Tickets follow their own rules.

## The page and its headline

Chief and each Manager keep a page in the shared page kit: text, checklists, tables, layouts, and charts. The page is a dashboard for the owner. Steps are checklists and numbers are charts. Text adds context that they do not show.

Charts read the shared, dated [measures](measures.md) and datasets. The server does the arithmetic and the browser only draws it. A chart with a date axis offers daily, weekly, and monthly bars. A page's charts come in one read with a revision that moves with the page, the measure data, and the day, so the browser reads them again only when it moves. Some charts carry manual controls that write to a shared manual measure. A missing value stays missing. A line or bar chart keeps its whole card in every state: with no readings it says "No data yet" inside an empty plot, and while its readings load it draws the empty frame. Lines run straight from reading to reading, whole readings get whole-number ticks, and a measure chart's headline says which day its number is. A line chart with a legend draws many named lines, each in its own palette hue or dashed, and its legend turns single lines on and off for that browser tab. Line charts split by `project` or `project_id` use the shared series colours in order and show no legend. A press names the [projects](projects.md). A stacked bar chart draws one blue column for each period, its total, and the pop-up lists the parts, largest first. A bar chart of named things draws rows of name, bar and value, and shortens a list of more than 9. Bars that meet their target are solid blue and bars that miss it are paler. When days would be thinner than 6px, a bar chart shows weeks and says so under its number: a chart that adds up its days shows the sum of the week, a chart with a binding shows the weekly reading from the server, and any other chart shows the average day.

A table can hold authored rows or bind to a dataset. The binding selects a date, dimensions, or numeric fields for its columns and specifies how many recent periods to display. The table refreshes with the page readings after the source publishes results. A note reports unavailable data and incomplete coverage.

An `html` block shows an HTML file live, in the same sealed frame as a proposal. `staff page edit` packs the pictures, styles and scripts of the file into it and sends it first. The home keeps its own copy (`manager_page_html`), and the block then names that copy. So the page stays as it was saved when the file changes or goes, and an agent saves the page again to show a new version. A copy leaves with the page that last named it. The final page of Review that The Boss saves keeps its copy in the same place. Everyone who can read the page can read its copies. Tall HTML scrolls in a window of at most 640 pixels or 70% of the screen height, and it never opens to its whole length on the page, because a side panel inside it would then be as tall as the whole HTML. Full screen shows more. A form in it cannot send answers.

A `buttons` block and the `actions` of a section hold **action buttons**, for things that the owner asks for again and again. Each action has a name, a label and one step: create a Ticket, now or at the next 9:00, or send a message to the agent. It can ask for an answer first, or ask before a serious step. A press sends the name and the button that the owner saw, and the server reads what to do from the saved page. If the button changes or disappears while the User types, the box stays open on the web and iPhone. The server refuses the press, and the User can copy the answer. An app build that does not send the button gets no such check. The agent creates the Ticket, so a button can do only what the agent can do, and the usual reviews stay. A Ticket for a later time is a one-time schedule of the agent. A message ends with `(Button: LABEL)`, because the agent wrote its words. The message itself ends no waiting message in Review. On the page of a Manager or The Boss the chat then opens, and an open chat marks its messages as read. Only the owner or The Boss can press. The same press within three seconds does its work once, also from two windows. The server saves the answer in `button_presses` when it creates or schedules a Worker. For all buttons, including messages, it also saves the answer for each press that joined the first. After a restart, "Try again" still returns that answer. Buttons can stand above the Tickets, at most a third of the window high. The iPhone app shows them too, and it keeps them when it saves a tick. An app build from before the buttons shows nothing in their place.

A button can name something that goes away later: a Worker type, a machine, a Manager, a [project](projects.md), an account, a model or a blocking Ticket. The page still saves while that button stays the same, whatever the order of its fields. A new or changed button gets a refusal that names the button and the missing thing. A press says what is missing and who can repair the button. `server/action_buttons/missing.ts` holds these sentences.

An agent can draw its buttons in HTML, as `<button data-panels="NAME">LABEL</button>` or `<button data-regular-staff="NAME">LABEL</button>`. Each mark in agent HTML has these two names, and the readers of this version take both. The script that runs first in the sealed frame (`insideFrame.js`) reports a press only for an event that the browser marks as trusted, on its own channel, and with its own copies of the browser functions. The screen then finds the name in the saved actions and checks that the button shows the saved label. A press without a pointer on the button itself, for example with Enter or on a label, always opens the box first, because HTML can move the focus. HTML can still put wrong words around a button, so Regular Staff says what was done. On the web, a direct press that needs no answer or confirmation shows progress beside the button. A sent message shows a brief check mark without repeating the message. Other actions show their result in the same space. A failure shows the error and offers a retry when available.

Links in agent HTML work like links in chat. This includes web addresses, files and pages of the app, such as `#/workspace/TICKET_ID`. A pointer must go down and up on the link. One press opens the link on a closed page too. These rules apply to cards, chat and the large viewer on the web, Mac and iPhone.

The page can name one chart or checklist block as its **headline**: `page.headline = {block_id, deadline?}`. Regular Staff computes its status: a chart from its own target, and a checklist from whether every item is done by the optional deadline. The web and desktop sidebars show the status on hover.

The owner, Chief, Managers, and Workers talk through Send Message, which delivers a real prompt into the recipient's conversation. Two Managers can message each other. That is speech, not authority over each other's Tickets.

## How a Manager hears about work

Some events become **notices**, real prompts sent to the responsible Chief or Manager conversation:

- a Ticket proposal parked for that Manager or for Chief, with the mover's name if the review changed hands;
- a review that someone else moves away from that Manager or Chief;
- a worker step erroring on an ordinary Manager's child Ticket;
- a Ticket turn failing when an agent holds that Ticket's review;
- a [measure source](measures.md) failing when that Manager or Chief is responsible for it;
- a Ticket moved to that Manager or the Chief by someone else;
- a Ticket that reaches its final Stage after someone else approves it or Regular Staff accepts it automatically;
- a message that Manager or the Chief sent that did not arrive.

Each notice is a [need](needs.md), written in the same transaction as the event that caused it. The mover sends every waiting notice for one recipient as one message, so a crash cannot lose one and a later change cannot repeat one. The mover drops stale notices, such as a completion notice for a deleted Ticket. A note on the approval that ends a Ticket goes into the completion notice, because no Worker gets it. If the Manager is archived first, the notice waits for a restore. If it is deleted first, that notice goes to The Boss. Backlog pauses an undelivered proposal notice until resume. Completion and failure notices still go out. Replying to a notice approves nothing. Proposals are decided only through the [Ticket lifecycle](tickets.md).

Owner events reach the owner through [Review](review.md) and [notifications](notifications.md) instead.

## Settlement

The User and The Boss can settle a Manager. A Manager cannot settle another Manager. A settled Manager leaves the active part of the Workspace rail and can be reopened from More › Settled on the web and Mac. Its children keep running. Their proposals, unread messages and asks leave Review while the Manager is settled. They come back if it is reopened or the Ticket moves to a live Manager or to The Boss. The pages of the Ticket and of the settled Manager still show a proposal, and the User can decide it there. Settled means "don't put new work here", not "stop". Each rail card carries its background with its words through movement, size changes, and fades.

## Archive, restore and delete

Only the owner and the Chief can archive, restore or delete a Manager. The Manager's menu, **Settings › Archived** and `staff manager` offer the same actions.

**Archive ends a Manager and keeps its record.** The Manager stops, also in the middle of a turn. It leaves the sidebar for Settings › Archived. All its Tickets, open, backlogged and done, are archived with it and stay with it. Their Workers stop too, and their chats, pages and files stay readable. One press on Archive, or one command, archives with no question. The Manager leaves the screen at the press. If the archive fails, it comes back with the reason. After a lost answer, the app reads the Manager again before it reports a failure. An archived Manager is also settled, so every rule for settled Managers covers it. In addition, it takes no message, no notice and no new Ticket.

A Ticket stores nothing about the archive. It is archived while its Manager is (`ticket_is_archived` in `supervisors.ts`). It leaves the sidebar, Review and the lists of open work. Nobody can decide its proposal or message its Worker, and no step starts. The clean-up of finished Tickets does not touch its folder. A Ticket elsewhere that it blocks stays blocked, and its page marks the blocker as archived. An open Ticket that moves to an active Manager works again.

**Restore makes it active again**, at the end of the sidebar and with the same chat. Its Tickets come back with it, and a proposal waits again without a second alert. A Worker that lost its turn continues its step. That turn does not count to the limit of resumes. A message of a person or an agent that waited in the queue goes out now. While the Manager is archived it stays in the queue, in its place, also after a server restart. It does not keep a cloud computer awake and does not hold back an update. A question ended with the turn, and the agent can ask again. If the old agent still runs, new messages wait until its process is gone. So one chat never has two agents.

**Delete removes the Manager, its schedules, its page and its files, on every machine.** One choice covers all its Tickets, open and done. They move to the Chief or a named Manager, or they are deleted too. Without a choice, the server refuses to delete a Manager that has Tickets.

A delete of the Tickets has three steps:

1. **Agree.** The dialog reads its numbers and a code for them together, and sends the code back. If the Tickets changed since then, the server deletes nothing and the dialog shows the new numbers. The command line has no dialog, so its list is fixed when the command arrives.
2. **Stop.** Panels ends all Workers on the list and the Manager by force, at the same time. It waits 10 seconds at most for all of them together. Until the delete ends, none of them takes a message or starts work.
3. **Delete.** One write removes the Tickets and the Manager, also when an agent did not stop yet. If the write fails, nothing is deleted. The Tickets then take work again at once, also after a server restart, and their waiting messages stay.

**An agent that did not stop loses its rights.** The same write marks it, so Panels refuses its commands, proposals, messages and late results. While its machine is connected, Panels repeats the stop each minute until the process is gone. A machine that was away gets the stop when it returns. The mark is stored, so all of this survives a server restart. A machine removes the folder of a deleted Ticket only when its process is gone. The folder of a deleted Manager on the home goes at once, and again at that time if the old process wrote it. Another machine that has a folder of the Manager, also from before a move, [asks the home](executor.md) and removes it. A machine that was away does this when it returns. An archive and the delete of one Ticket work the same way.

A Ticket that arrives during the delete goes to the Chief. A Ticket that moved away stays with its new Manager. A damaged Ticket can be deleted with its Manager or alone. Before the delete, the dialog names the open Tickets outside the Manager that lose their last blocker, because their work can then start. Another archive, restore, delete or preview of the same Manager waits for the first to end.

On delete, reviews that the Manager held on its Tickets move to the new holder with them. A Ticket elsewhere that names the Manager as its Reviewer goes to its own supervisor, also on archive. On archive, the measure sources of the Manager and its Tickets stay and are not read. On delete, the Manager's measure sources go to the new holder, or to the Chief when the Tickets are deleted. If a crash cuts a delete short, startup puts the files of a Manager that remains back, and removes those of a deleted one.

## Launch setup

The owner and Chief set the default backend, model, and reasoning for new Managers, and can choose them when creating a Manager. They can change any one Manager's model and reasoning with `staff manager configure`. A change applies to the next message and does not interrupt a running turn. An existing conversation keeps its backend. Switching backend means starting a new conversation.

## Where it shows up

Manager and Chief pages display their text without owner edits. Agents still update the text through their tools. Charts, tables, checklists, and conversations retain their controls.

The Workspace shows The Boss first, then active Managers. In Focus and All, each card has a compact header above one list of Tickets. Each row shows one mark, and rows with the same mark stand together: Needs your review, then the blue dot (a message for the User or a question to answer), With you, Stuck, Needs Manager review, working, and idle rows last. A pointer resting on a mark names it. The marks that need the User take the card's colour, and every spinner in a card is grey. Every spinner in the app turns in step. `web/src/lib/railMark.ts` selects the mark. The server supplies the group order. Settled Managers open from the Settled icon in the sidebar's bottom bar. A Manager page shows its header, recap, conversation, and current work. The Files row starts closed on each visit, shows the file count and opens into a card.

Web and desktop save the sidebar choice. The switch goes from Managers only to Focus to All. All is the default. Each card always holds all of its active Tickets. Done, backlogged and Blocked Tickets stay out. Focus hides With staff Tickets and those that need Manager review, with an exception for Tickets with a message for the User. Managers only shows large illustrated cards for The Boss and each Manager without Tickets. On these cards, small gray copies of the Manager's character stand on the ground below the name, one for each Ticket at work, 20 at most. The server sends the list of working Tickets, because the sidebar does not load every Ticket. It counts a blocked Ticket while its Worker works. It does not count a Ticket on a machine that is away, because its state is unknown. The hover preview gives the full number. An envelope behind the character's shoulder means an unread message. When the Manager works, three dots in the spinner gray appear in a light gray rectangle the size of the envelope. The iPhone sidebar shows the same crew in full color by default and shows the message or the work in a speech bubble. On both, the message comes first until the User reads it. The portrait character selects the scene on every device. Managers with the same character share the scene in their own colors. Settled works the same in all three views, and no view shows an archived Manager.

A press on the switch only shows, hides and moves things. Each card draws its picture one time, soon after the sidebar opens, and keeps it in every mode. It also measures its name one time in each mode, because each measurement in a press makes the browser lay out the page again.

Ticket groups appear below the header, before the document. They use the sidebar order, with For later and Done last. Each heading shows the mark that the sidebar gives to its state, in the same color. The With staff ring turns while any Worker in that group works, even when the group is closed. Empty has no mark. For later and Done have their own icons. On web and desktop, `web/src/components/RailMark.svelte` draws each mark. On iPhone, `TicketActivityMark` draws the same marks for headings, rows and the current stage of a Worker. Done shows the most recently completed Tickets first. Later edits do not change that order. Sidebar Focus does not affect the page. Needs your review, Needs your answer and With you start open. Each group keeps its count when open or closed. An open group loads one page at a time and shows activity and unread marks. A closed group hides every Ticket. The choice lasts for the visit. Empty groups stay hidden. On web and desktop, hovering over a Worker row opens the same preview card as in the sidebar, including for For later and Done Tickets. The card opens beside the cursor, over part of the row, and stays there until the cursor goes to another row. Keyboard focus opens it after the title.

Chief and Manager recaps keep the time of their latest nonempty recap. Manager lists show active Managers by default, with recap freshness and a count of each Manager's Tickets by need. Backlogged and done Tickets have their own counts and never count as waiting. Workspace reads also include each child Ticket's recap and freshness.

`staff manager show` gives the page's read and edit commands. `staff page` reads and edits Manager and Chief documents, and `staff page schema` explains the accepted content. The plain purpose, recap, and artifacts remain separate.

`staff page preview` shows an agent its page as the owner sees it. Agents cannot open the web app, so the command loads this installation's built app in a headless Chromium and saves a desktop and a phone image. Each API read goes through the agent's own CLI read path, and the command refuses every write, so a preview changes nothing. The browser's live socket is answered inside the command from the HTTP navigation snapshot. The command lists any read that failed, because that part of the image can be empty. The machine needs a Playwright Chromium. Without one, the command prints the install command.

## Decisions that shape it

- **No private API.** A Manager's power is exactly what the authority rule gives it over its current children.
- **Notices are written with their cause.** A supervisor is never told about something that did not commit, and never misses something that did.
- **Settlement pauses schedules.** Work in flight keeps its normal rules. Archive stops the Manager and all its Workers.

## Code

- `server/managers/`: the record, settlement, archive and deletion (`service.ts`), launch settings, and avatars (`logic/avatar.ts` holds the catalog and the default rule).
- `server/managers/supervisors.ts`: the agent key and the ID of the Chief and of each Manager, and `ORDINARY_MANAGERS`, the read that leaves The Boss out. Every list of Managers uses it.
- `server/pages/`: page charts, readings, and headlines.
- `server/managers/page_html.ts`: the copies of the HTML on a page. `server/cli/page_files.ts` sends them.
- `server/action_buttons/`: the press on a button. `kinds/` holds what a button can do, one file for each kind. `web/src/components/actionButtons/` draws the buttons and the box, and `ios/RegularStaff/Features/Pages/Components/ActionButtons.swift` does it in the iPhone app.
- `server/packages/`: the format, Hire, drafts and Publish. `package_list/`: the list service and its runbook.
- `server/schedules/`: the clock, saved Ticket definitions, commands and API.
- `server/needs/`: notices and the mover that delivers them.
- `server/worker_settings/`: the settings routes of the Chief.
- `web/src/components/ManagerWorkspace.svelte` and `web/src/components/ChiefConversation.svelte`: the screens.

_Last verified: 2026-12-25._
