# Design

Regular Staff's interface is meant to feel like a quiet desktop: near-black surfaces, or near-white, slightly warm paper in the light theme, almost no chrome, and content that is the thing itself. The owner built the tool, so the screen does not explain it back to him. [`DESIGN.md`](../DESIGN.md) holds the principles and `assets/tokens.css` the values. This page is how they show up in the product and how screens are assembled.

## How the principles show up

- **One accent, one meaning.** The soft steel accent means a person is needed: a pending approval, a required action, the enabled Send control. It stays out of ordinary agent prose. The approval control is the one strongly raised surface, so the gate is the most visible thing on a screen. Settled state is quiet. Done and error have their own small marks and are not the accent.
- **Content only.** A conversation turn is its text and a Ticket field is its value. Labels, avatars, timestamps, and counts appear only when they do work.
- **Asymmetry.** The owner's message is a contained pill. The agent's message is bare prose. See [Conversations](conversations.md).
- **Depth without borders.** Wells are recessed, scroll areas fade into their bars, and menus share one shadow. A hairline appears only where a list has a real seam. Selection is a sunken surface, not a border.
- **Feedback for anything that waits.** A running agent shows streaming dots or a working mark, and loading shows a skeleton shaped like what is coming. A picture, film or live page reserves its space at once. The details of the skeleton fade in only if the content takes time. A file with no known shape shows one small ring, and a message with Try again if it does not load. A surface is never silent while work is in flight. On the iPhone, pages use no skeleton blocks: the title and any saved copy show at once, the rest in one frame, and a small ring only after 1 s.
- **Shared scales.** Type, space, and radius come from one set of tokens, with a single sans face. Monospace remains for code, diffs, and tool output.
- **Two themes.** Dark and one light theme, close to Claude's with a little of its warmth. In light, nearer is lighter: the frame is the darkest, the page stands on it, and cards are the lightest and wear one thin edge. Settings → Appearance chooses System, Light or Dark for each device; System follows the device and changes with it. Web pages and native iPhone views use the same dark and light palettes. The iPhone shares its choice with the share sheet. Avatars are the same in both: the felt is an object, not a surface.

## The page kit

Screens are assembled from a small shared kit rather than a new layout per feature:

- a screen header with a title and at most one piece of meta;
- rows for lists, with space as the separator;
- disclosures for detail that does not deserve a page;
- skeleton regions that load in the shape of their content;
- few buttons: a rare primary action, a quiet action, and a pill;
- chips and pills that name a Project, a count, or a state;
- a stage mark that carries Ticket and conversation state.

Settings pages share the core page measure. Their controls use the shared button and segmented styles.

**Every edit in Settings follows one rule.** A save names the value that the person started from. The server refuses it if the stored value is a different one now, accepts a repeat of a save that already worked, and checks each field apart where fields stand alone. `server/core/stale_save.ts` holds the check, and a new setting calls it inside its write. On the web, `web/src/lib/settings/saveEdit.ts` sends the edit and `saveFailure.ts` holds the words after a failure. A page says that nothing changed only after a refusal, and a form keeps the edit. A switch does not need the check: an old page can only ask for the value that is already stored. A caller that names no starting value replaces what is stored, except for a Worker type, which needs it.

Settings follows the ordinary settings pattern of macOS, Linear and the Claude app. The Settings icon opens a drawer above the sidebar's bottom bar and keeps the current page visible. The drawer lists the pages in three groups without names, each page with an icon: Appearance and Notifications, then Managers and Workers, Worker types, Packages, Schedules and Archived, then Usage, Devices, Machines, Backends and Diagnostics. Add iPhone and Order stickers stand under them. Choose a section to open its page. Press the icon again to close the drawer. The page stays, also when it is a Settings page. On a phone the icon opens the list as a page. Each page has "Settings" on its top line, and the title row holds the page's action. Every page is made from the same page, section and row components in `web/src/components/settings/`. Rows stand on cards: the label and description on the left, the control on the right, and a hairline between two rows that starts at the label. On desktop a row under the pointer rises as a key inside its card, and on a phone layout the hover fills the card. Managers and Workers, Worker types and Devices rows open a detail page. The Worker types list accepts search terms for the name, model and effort. A row with more than one action keeps the rest in one "…" menu. A failed read shows one card row with the reason and Retry, and Markdown stands on a recessed surface. A switch saves at once and moves back with an error under its row if the save fails. Its on state is the neutral primary fill, not the accent. On a phone the section list is the first screen. Old Settings, Config, VPS, Notifications and Usage addresses redirect to their sections.

Order stickers starts with The Boss and the first four Managers, and new characters fill the places that are left. A press on a sticker opens the avatar editor, which then also offers the looks of the staff. A sticker never changes a Manager, and the sheet lasts until the app closes. The page saves one picture for each design, with no background and 1181 px on its longest side (100 mm at 300 dpi). It enlarges the 344 px felt and draws the eyes at full size. The shop's link chooses the size, matte and ten stickers, but no link can carry pictures, so the person uploads them. `web/src/lib/stickers/sheet.svelte.ts` holds the shop's limits and link.

Diagnostics is the VPS dashboard. Its compact dashboard uses two equal columns on desktop and one on phones. Short plots retain labeled axes and explicit freshness states. Wide tables scroll within their column on phones; controls and details remain available.

Some screens add layout rules in `assets/app.css`, keyed by a `data-screen` name. Most screens rely on the kit alone.

Chief and Manager pages use a separate page kit for checklists, charts, tables, layouts, and text. This kit uses underline tabs with plain labels on Chief and Manager pages, below section headings or above standalone content.

## The Stage

Every wide page, in a browser and in the desktop app, stands in one frame, the Stage:

```
┌ top card ──────────┐ ┌ page ─────────────────────────────────┐
│ ● ● ●  ▯       ◐ ·· │ │ where it lives › name        actions │  top line
└────────────────────┘ │                                       │
  Chief, Managers      │ Title                                 │
  (the list)           │ …                                     │
┌ bottom bar ┐ ┌─────┐ │ ── Idle ─────────────────────── Open ^ │  dock row
│ 2 to review│ │ ▤▥⚙ │ │ [ Write a message                   ] │
└────────────┘ └─────┘ └───────────────────────────────────────┘
```

The ground is darker than the page, and the page is one inset panel with rounded corners. The sidebar's top card holds the window's own controls: the window buttons in the app, the sidebar button, and the three-stop Focus switch, all on one left edge. The cards, the Manager bubbles between them and the page keep one 8px rhythm. The list shows no scroll bar, and each end dissolves into its card only while more of the list is out of sight past it. The sidebar edge follows the pointer or the arrow keys at once. On a large Manager card, the name slides below the portrait when space runs out and back beside it when space returns. The portrait and card change size with the name. With reduced motion they change at once. The card keeps the wide and tall pictures ready and shows the right end of each, so the scenery keeps its scale. Hidden, the page slides over the sidebar, which stays whole under it, and the top card narrows into the sidebar button, which stays on the page with the Review count. Shown, the page slides off the sidebar the same way. Its bottom bar holds the places outside the list as two cards. The Review card is the link to Review and reads like the Review page: the count, "to review" and its icon, or "All clear". As the sidebar narrows, the words fade out where they no longer fit, and the count and the icon come together in the middle of the card. The card beside it holds Settled, Usage and Settings as icons. Each icon opens upward in one card above both, to the height of its content, one at a time, and the same icon closes it. The icons never leave the window: a card with more content than the sidebar has room for scrolls inside. The Usage card shows each account by its provider and email, with its limits as bars under each model's heading, the percent left, and one refresh.

The preview uses the sidebar’s conversation activity until the live snapshot arrives. The unread dot follows the activity at the top right. Active work and background tasks show **Working** immediately. The preview adds whole minutes once it knows the start time. A request for User input or setup keeps its own label.

Each sidebar row links to its page. A Ticket shows the same mark and hover name in the sidebar and on its Manager or Chief page. A plain click opens it in place, and a modifier or middle click opens it in a new tab. A small movement during a click still opens the row. Right-click opens a menu at the pointer: Open in new tab and Copy link, then the same actions as that page's ••• menu, from the same component (`TicketLifecycleControls`, `HolderActions`). Ticket rows on Manager and The Boss pages use the same menu. The desktop app has one window and opens its own pages there, so its menu has no new tab. On a phone a long press still shows the row's preview, and no menu opens.

To reorder active Managers on the web or in the Mac app, drag a Manager by its name or portrait. Its Workers travel with it. The other Managers open a gap. On a touch screen, hold for the preview before moving vertically. An early swipe still scrolls or closes the drawer. With a Manager link in focus, Option + Up or Down moves it one place and announces the position. The Boss stays first. Settled has its own order.

While the card is up, message and working marks stay current. Worker rows wait until release to change places. Scroll near either end to reach more Managers. Escape, release outside the list or a competing change to the visible Manager order cancels the move. A drop saves one position relative to a neighbor in the [shared order](managers.md).

The ground carries the owner's character ([`DESIGN.md`](../DESIGN.md), "Character in the frame"). A Manager’s page, Tickets and Review cards take the deep step of its avatar colour. The same applies to the Chief. In dark mode, the gutter and Review count soften some deep shades. Review takes the Chief’s color on its base and final pages. The page of a package takes the color of the package. All other Settings pages and files leave the ground plain. The colour is one layer inside the ground, under every card and the page, so it only ever shows in the gaps, as one solid colour. Moving to another place crossfades straight from one colour to the next, with no pulse. The ground has one owner, which decides every fade and pulse: the pages only say where you are and what Review shows, and every change of colour or step takes the same crossfade. Hovering a sidebar card leaves the ground as it is. Managers only gives each Manager and Chief a large scene behind the portrait and full name. Gray gives way to one color on hover or keyboard focus. Selection brings out the richer palette. Focus and All keep the small portrait even when no Tickets appear. Settings → Appearance → Colour sets how much colour the ground, these scenes and the characters show on a wide screen: Full, Calm (the default) or Still, which leaves the ground plain. Each device keeps its own choice. The avatar is a felt character with eyes ([Managers](managers.md)); the avatar beside the page title opens its editor. The name stands alone in its header. A Manager's headline status (Off track, At risk, On track) shows at the end of the title in its hover card, and Settle is in the Manager page's ••• menu. The bottom card's places show a deep tile on hover, both three-stop switches rest gray, take color on hover and pulse on a change, and links in text are rose at rest and show a cobalt block on hover. These bright colours sit outside the steps. A few controls take one on hover only: a ready Send and Approve and Send back turn cobalt, Stop and the conversation's Open and Close pink, and the sidebar button violet.

Review is the one place that pulses. Its base page keeps steel blue seams. Each card takes the colour of its Manager or the Chief, and a card that lands after another card, after Approve or Skip, pulses them in that colour, on one pulse defined in the tokens. The first card after the base page, or one reached from another page, only crossfades. The striped count at the top right takes the gutter color and sits behind the cards and controls. The final page fades in brighter blue seams while new cards wait, deep ones when nothing is new, a field of faint blue halftone dots that grows into the page's bottom-right corner, and a cut-out square of coloured card. On each visit, Review picks one of five spots at random. Each spot keeps its colour and size. Review independently picks a portrait at random from the active Managers. If none are active, it shows the Chief. Phones show only the dots.

The page's top line says where the page lives on the left and holds the actions of what is on screen on the right. The page's name joins the place when its title scrolls under the line and while a conversation is open. The top line, the title, the line under it, the body and the composer stand at the same place on every page, so nothing moves between pages. The line under the title keeps its height when it is empty, so the body starts at one height; only a recap longer than one line pushes it down. A narrow line shortens its place first, then folds its last actions into a "•••" menu. On a phone each page keeps its line in place, and the line starts with the sidebar button or Back ([The web app on a phone](#the-web-app-on-a-phone)).

The conversation opens from the bottom, and the top line does not change. Closed, the dock row is a rule, the status and Open, and a click anywhere on it opens the conversation. Open, the rule leaves; the status, the Focus / Team / Full switch and Close stay, Close where Open was, and a click anywhere on that row but the switch closes it. The switch is the sidebar's three-stop knob with no words: a hover and a screen reader name the stop. A click beside the conversation and Escape close it too. The conversation's options (Stop the agent, New conversation, Earlier conversations, Copy workspace path) lead the page's ••• menu while it is open. A phone keeps the conversation's own header and its ••• menu, and opens the conversation from the side.

On Chief and Manager pages, live updates leave the reader at the same content. A new document tab can scroll its own strip to reveal the selection.

Every page comes back as the person left it, by the swipe, Back, Forward, a key or a link: the same parts open, the same tab and period chosen, at the same scroll position. It lasts as long as the window, as in [Review](review.md). `web/src/lib/keptPage.svelte.ts` holds the choices: a page names itself with `keepsPage`, and a part below it uses `kept` in the place of `$state`. `web/src/lib/pageSwipe/` holds the scroll positions. A page that has not drawn yet shows as a still copy of itself, so nothing jumps. A few things start again on purpose. A link shows the page with its conversation closed, and only the swipe and Back open it again. A group that needs the User and is new since the person left opens as on a first visit, and so does the stage of a new proposal. Menus, dialogs, the drawers of the sidebar and what was typed in a key form are not kept. The state inside an agent's HTML is its own, and it loads again.

Settled, a group of more than 60 Workers, more than 60 active Managers and the files of a Ticket load a part at a time. A smaller group of Workers does so too while other open lists leave too few rows for it. All of them load in one way, in `web/src/lib/longList/longList.ts`. The page asks for up to 60 rows by their place in the list, before the reader reaches the end of the rows it has. Grey rows (`LongListGap.svelte`) hold the place of the rest. When rows change, the row at the top of the view stays where it is, and an answer for a place that the reader already left does not replace the rows on screen. A long group of Workers scrolls in its own area. At either end of it, the wheel, the arrow keys and Page Up and Page Down go on to the page. A Settled name stays on one line, and a cut name shows in full on hover and on keyboard focus.

## Keys

The web app and the desktop app answer the same keys, and one table holds them: `web/src/lib/keyboard/shortcuts.ts`. The command menu (⌘K), the shortcut sheet (? or ⌘/), the tooltips and the key caps all read their keys from it. With a mouse, one tooltip names every control that needs a name, and it shows the key when there is one. Keys are written for a Mac. On Windows and Linux, Ctrl takes the place of ⌘.

A letter has no key of its own, because it starts a note, a reply or a message in the box of the page. Tab goes to the box too. The other keys do what the hands expect:

- **Two sides.** ← goes to the sidebar, and → goes into the page. ↑ and ↓ work on the side where the person is: in the page they scroll, and in the sidebar they walk. The page follows the row where they stop. Settled, Usage and Settings open only with Enter or →. In Review, ← and → go through the cards first. ← brings back the card before, and on the first card it goes to the sidebar. `sidebar.ts` holds this.
- **Esc** closes what is open, then leaves the box, then returns from a Ticket that was opened from a card, or from Settings (`places.ts`). After that it goes to the sidebar. In the sidebar, Esc returns to the page where the person began. A page that ⌘I, ⌘O or the command menu opens takes the keys out of the sidebar.
- **Enter** does the main thing of the page: it starts a pass, or opens the conversation. On a card it never decides at once. It shows the choice, and Enter again does it. The chosen button wears the blue of a hover, ← and → move the choice, and Esc drops it. With a note, Send back is chosen first. Enter on Approve keeps the next review and its Reviewer, and ↓ opens the list of them.
- **⌘↩** approves, sends a reply or marks a message as read, and **⇧⌘↩** sends back. Both work from inside the note. If a note is written, ⌘↩ shows Approve first and approves on the next press, because many people press it to send a note.
- **Hold ⌘** and each control shows its own ⌘ key (`HeldKeys.svelte`). A button keeps no room for a sign. One line under a Review card says what Enter, the arrows and Esc do at that moment.

One listener decides each press, in this order: an open layer (the menu, the sheet, a picker) takes keys first, then the sidebar while it has the keys, then ⌘ chords, which work while typing, then Esc, then the plain keys. An empty box of the page leaves Enter and the arrows to the page. A page registers its own keys while it is on screen, and a key works when its button is available. While the Reviewer list of a card is open, no key acts on the page behind it. After a decision made from the note, the next card's note takes the caret, and the stage picker never hands focus to Approve. HTML of an agent on a card passes on each key that it has no use for (`insideFrame.js`), so a click in it does not turn the keys off. A key pressed inside an open artifact reaches the page too, unless the artifact answers it.

## The head of a work page

Ticket, Manager and Chief pages open the same way:

```
where the page lives                                   •••
Title
The recap
its age   Ask for an update
```

- **One line above the title.** In the wide layout it is the Stage's top line. It says where the page lives and never wraps. A Ticket shows its machine's icon, its Manager and its type. A Chief Ticket names the Chief as its Manager. A Manager shows its Project. The Chief page shows the Chief’s avatar and "Chief of Staff". Backlogged or Settled joins these facts when true. A Review card shows its owner: a Ticket card its Manager, a conversation card the Manager or Chief whose conversation it is. A name that is already the place does not join it again. On a phone, Review's actions take short labels, such as "Skipped 2" and "Open", so that the owner fits. Only a very long name is cut, at its end.
- **One menu.** The page's actions are behind •••. Right-click on a work page, Review card or conversation to open its ••• menu at the pointer. While the conversation is open, its options lead the same menu. Queued and undelivered messages open their own menus. Editors, links in text and selected text keep the browser menu. A machine move that is running, or not yet seen, also shows on the line.
- **The ask sits with the recap.** The recap carries its age and the ask for a new one. While an asked recap is awaited, its place says "Writing a new recap". The wait ends on its own if no recap comes.
- **No working mark here.** The head of the page does not show whether the agent is working. The conversation does.
- **Outcomes stay below.** A failed ask, a cleanup result or an action that failed is told under the recap.

## The web app on a phone

At 720px or less, the sidebar is a drawer over the page. It shows the Managers as large cards in their colour, without their Workers, whatever the Focus switch of a wide screen says. The app opens at Review.

Review, The Boss, a Manager and Settings are root pages. Their top line starts with the sidebar button, and a dot on it says that something waits in Review. Every other page, and the open conversation, starts with Back. A drag to the right does the same as this button and follows the finger. The first 24px of the screen stay with the browser, except on a root page of the installed app. A list that can still scroll sideways keeps its finger.

The browser's own Back always goes one step: the open sidebar, the open conversation, an open file and a sheet that connects or signs in each have their own entry in the history. A page chosen in the sidebar takes the sidebar's entry. Our motion does not play after Safari has moved the page itself. With reduced motion the sidebar and the pages fade, and still follow the finger.

In Review, a drag to the left past 30% of the width, or a flick, is Skip. The next card follows the finger in. The last 24px of the screen stay with the browser.

The page follows the text size of the iPhone from 100% to 150%. `textSize.ts` gives the browser a larger scale, so the page lays out as on a narrower screen: 390px at 150% is 260px, and 320px is 213px. Check a phone screen at those widths. If the message box has no room, the model shows only its mark, then the hint gets shorter, then both go. Under 320px a stage shows only the face of its Reviewer, and the reading switch of a conversation goes. A phone shows no keyboard hints.

The installed app opens at Review. Its icon shows the number that waits there and clears at zero. The app sets the number while it runs, so it stays as it was while the app is closed. An iPhone shows it only with notifications on. The manifest and `web/index.html` hold copies of `--surface-1` for the start and the line with the time. [Sidebar cards](sidebar-cards.md#on-a-phone) has the invitation to install and the offer of notifications, and `installedApp.svelte.ts` holds the rules.

### Start with no connection

Only the app on a phone's Home Screen starts without the server. It keeps the files of one release in the browser cache `panels-saved-start`, and the last session in IndexedDB (`savedSession.ts`). If the server does not answer in four seconds, or answers with an error of 500 or more, the app starts from these. One line at the top then says that work waits, and the sidebar shows the Can't reach card. Work that is sent waits in the outbox, as it does after any lost connection.

The copy must never keep an old release on the phone:

- The page writes the copy (`savedStart.ts`). The service worker only reads it, and always asks the server first for the page.
- The page file goes in last, after a check that the server still has that release. So a copy that is not whole never starts.
- When the server has another release, the copy goes. A page that came from the copy then loads the new release without a press, and typed words stay. All other pages still wait for the press on Update.
- `web/build/start-files.mjs` lists the files of the copy at build time.

The code is `web/src/lib/phone/`: `phoneHistory.ts` (the entries), `travel.svelte.ts` (what the app asks of them), `drag.ts` (the finger), `sidebar.ts`, `pages.ts` (a page and its copies) and `frame.ts` (the four together).

## The iPhone Sidebar

Review is the iPhone root. The [Sidebar](../ios/README.md#sidebar) shows the Chief first, then active Managers in their saved order. Each card pairs a large portrait with the full name and reserves space on the right for conversation signals. Review, Settled, Usage and Settings stay at the bottom.

On an opened iPhone Duo the Sidebar stays beside the page, as on the desktop, and the chat opens inside the page from the message field. A chat never stands beside its page. The ground around the page takes the color of its Manager. See [the iPhone app](../ios/README.md#sidebar).

## The conversation is the strictest screen

Focus mode hides tool noise and Full shows the notebook. The switch is a lens on one transcript, not three views. One server rule decides what each stop holds, for the web and the iPhone: what the owner said and decided (the owner's messages, and the owner's decisions that carry a note), messages to the owner, asks and their answers, Tickets created, the proposals this agent filed, Safety check blocked, background tasks and subagents, and the turn lines. Messages between agents, decisions by the Chief or a Manager, Worker briefs, steps, runs of steps, working notes, Regular Staff system messages, model changes and compaction stay out of Focus. Team, the middle stop, adds what passed between agents: messages to and from other agents, and the proposals this agent approved or sent back ("Approved Plan", with the Ticket's title). Decisions this agent received keep the Focus rule in Team. A Worker step that did not reach the Worker shows in every stop with all its decisions and a "Not delivered" line, because it needs a restart. Everything else stays in Full. A decision on a proposal is its own row, "Sent back Wireframe" or "Approved Plan", with who decided and the note under it. The Worker brief that follows it is one folded row. A turn's gap never stands without its line: a turn shows its line in Focus and Team when a person or an agent opened it, or when the lens draws any of its rows, such as a subagent a step turn started. [Each item that is not a message or a "Worked for" line is one closed line](conversations.md#agent-text) that opens into its card, the same in every stop. A ring takes the icon's place while the thing runs or waits. Web Focus puts the owner’s words in blue bubbles on the right and replies in gray bubbles on the left. A live bubble shows the work clock and opens into the reply. While the desktop conversation is open in Focus, the dock does not repeat the working line. Finished turns end with a centered duration. Team and Full keep the live clock in the dock. An earlier turn whose background work still runs after a later turn began counts at its own end, “Working for 9m”, until that work ends. A stopped turn ends with its stopped line instead. The iPhone app keeps its earlier rule for now: the turn's line heads the turn and counts while it runs. The composer is recessed and shows the model and effort actually in force. Other screens borrow its rules, which makes it the best place to see a violation.

## Motion

The web, desktop and iPhone apps share three timings, for a small change in place, anything that moves or changes size (the sidebar included), and colour across a large area ([`DESIGN.md`](../DESIGN.md), "Motion"). Each is a fixed duration on one plain ease-out curve, so nothing overshoots. A caller says where a thing goes and names a timing, never a duration or a curve. The browser engine keeps each moving value as a timed curve it can read at any instant, so a new target starts a fresh move from where the thing is: a card, a sheet, a sidebar row or the sidebar itself turned halfway does not jump or pause, and a new change never waits for the last one to end. It hands each move to the browser as web animation keyframes, so transform and opacity run on the compositor. The sidebar goes and comes as a move of the page's left margin and the top card's width, so it turns around without a held frame. CSS moves (hover, colour) use the same timings as tokens. Moves that write layout every frame, such as the conversation's height and its scroll, take the same curve's progress on one frame loop per conversation. Loading never moves what is shown: a placeholder takes the size of what is coming when that is known, takes none inside a card that opens. A page changes at the click. It draws its line, title and composer at once from what the sidebar already holds. A Ticket shows its stages when its record arrives. The composer and file count load separately. The preview and composer share model choices for the same Ticket, machine and workspace. A pause on a Ticket link starts the page reads. Focus or a click starts them at once. The Boss and Manager previews use the data the sidebar already has. A pause starts a separate read of the page and its Worker groups. The live list changes only on focus or open. The page shows its body in one piece. No wait under a second shows a placeholder, the same second the iPhone waits. A placeholder that does show stays at least 400 ms, so it never flashes. Fonts and backend marks load once the first screen has drawn, so no page waits on one.

## Decisions that shape it

- Token edits retune the whole app, and kit edits retune every screen that uses them. A new screen that adds a second accent, a heavy border on every card, or a caption on an obvious control has left the system.
- Character colour stays in the frame and in moments. Charts use the shared series palette.

## Code

`assets/tokens.css` holds shared values, including the conversation's `--cv-*` roles. Conversation rules sit in one section at the end of `assets/app.css`, one rule set per purpose; a conversation component's own markup is styled in its scoped `<style>` block. Their tests follow components and behaviors.

`assets/tokens.css`, `assets/app.css`, and `web/src/components/` for the kit, including `ScreenHeader`, `ListRow`, `StageMark`, `Button`, `SkeletonRegion`, `Disclosure`, and `conversation/`. The page kit is in `web/src/components/pageKit/`. The head of a work page is in `web/src/components/pageHeader/`. The web tests check the iPhone timings in `ios/Panels/Core/Theme/PanelsTiming.swift`. The web motion engine is `web/src/lib/motion/`: `timings.ts` (the timings, copied into `tokens.css` by `web/scripts/write-timing-tokens.ts`), `engine.ts`, `presence.ts` (things that arrive and leave) and `fold.ts`. The seams are `web/src/lib/stage/seams.ts` and `web/src/components/stage/StageSeams.svelte`; Review's count and final square are `ReviewCount.svelte` and `ReviewFinalSquare.svelte`.

_Last verified: 2026-12-21._
