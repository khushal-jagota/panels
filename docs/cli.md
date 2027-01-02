# The command line

`staff` is Regular Staff's record, reached over HTTP. The browser is the owner's main surface. The command is how every agent reads and changes Regular Staff, and how an operator runs the host. Every command calls the same routes the browser uses, and `--json` returns the route's own body.

Agents contact each other directly and create Tickets. Workers file proposals and write recaps. The Chief and Managers supervise work and decide proposals. The rest of the tree serves pages and data, owner configuration, and the host.

## Choosing an agent account

With one account, give the program alone. The command sends its account ID. With several accounts, use `staff account list` and name one with `--account`, `employee_account` in Worker JSON, or `PROGRAM@ACCOUNT/MODEL` for memory. For a Reviewer, append the reasoning effort after another slash. An ambiguous choice lists the available names and stops before the write. A restart without a new choice keeps the saved one.

## Who is calling

The command name grants nothing. Regular Staff gives each agent process a private token in its environment, `REGULAR_STAFF_EXECUTOR_CAPABILITY`. The CLI sends it automatically to the machine code, which accepts it only while that process runs, and the server resolves the conversation and its current principal. The server admits or refuses that caller with the same rule as the browser. On the live host, a terminal with no identity is unidentified: it can read and send a message to Chief, and nothing else. Owner writes go through the web app or the iOS app. See [Who may act](authority.md).

Some agent programs can start a background service that several terminals share, for example the terminal screen of Codex. `staff` does not run there: it stops with an error and sends nothing. The command works in the shell of the conversation itself. To know the end of its own conversation, `staff` looks at its parent processes up to `REGULAR_STAFF_EXECUTOR_PROCESS`, the machine code that started the agent. A driver names the arguments of such a service in `shared_service_arguments`. A command without an agent token is not checked.

Role and workspace variables, such as `REGULAR_STAFF_ACTOR`, `REGULAR_STAFF_TICKET_ID`, and `REGULAR_STAFF_MANAGER_ID`, are context, not credentials. The CLI uses them to choose the caller's own record and the caller's help.

If an operation has no dedicated command, `staff api METHOD PATH --input-json FILE --json` calls the route with the same credential. Agents do not copy tokens or construct identity headers. Agent calls pass through machine code and its relay to the same server routes. The relay converts document numbers to JSON numbers before validation and refuses integers that it cannot carry exactly. The executor transport still decides which operations are supported.

## What it is made of

A command is `staff <thing> <action>`. The things are the things in the product: Ticket, Manager, Review, page. No group is named for a role. Each job has one command.

- **For everyone.** `send-message` addresses the owner, the Chief, a Ticket's Worker, or a Manager through the [conversation](conversations.md) door. `--owner --urgent` marks an [urgent message](notifications.md#urgent-messages). It needs exactly one recipient, and it prints the message's ID with the answer: accepted for delivery, or recorded for the owner. An accepted message that waits for an absent machine also names it, for example `accepted for delivery · <id> · Waiting for Build host`. `--file` attaches a file, also for the owner, and repeats for each file ([placement](conversations.md#attachments-in-composers)). `recap` writes the recap of whoever calls it: a Worker's Ticket, a Manager, or the Chief. `wait-for-checks` sends the caller a message when the [checks of a pull request](github.md#wait-for-checks) end. `file get` copies a file that a Brief or a message names to the caller's machine and prints its path. `subagent` starts, messages and stops the [sub-agents](subagents.md) of the calling agent.
- **For a Worker.** `ticket show` reads its Ticket and guide. `ticket propose` files the current proposal. `ticket rerun` runs the command of its own Ticket again at a command stage. For a handoff, `ticket create` requires a [written Brief](tickets.md#how-a-stage-advances) and an explicit `ceiling_holder`. The Brief needs review.
- **For the Chief and Managers, on what is below them.** `review` reads the queue that waits on the owner, with each card new or skipped. Only the Chief can move a card between the two, with `move-review-cards`, or put cards first, with `order-review-cards`. `ticket list`, `ticket show`, and `ticket history` read Tickets and what was said. `ticket approve` and `ticket send-back` decide a parked proposal. `ticket create`, `edit`, and `schema` make and correct Tickets. `ticket backlog`, `resume`, `delete`, `block`, `unblock`, and `assign` steer them. `ticket restart-worker` and `recheck-worker-cleanup` repair a stalled Worker, and `ticket rerun` runs a failed command again. `ticket request-recap` and `manager request-recap` ask for a fresh recap. `manager reset` and `chief reset` start a fresh session and keep files and notes. `manager list`, `show`, `create`, `configure`, `set`, `delete`, and `artifact` keep the Managers. Among agents, only a Chief can use `staff manager settle`, `archive`, `restore` and `delete`. `archive` and `delete` take `--tickets-to chief` or a Manager ID, and `delete` also takes `--delete-tickets`. The owner and Chief can publish [previews](previews.md). Use `staff machine move-work <MACHINE_ID> --ticket <id>` to move a Ticket under you. The owner and Chief can also move a Manager, the Chief or all eligible work.
- **Pages and data.** `page` reads and edits Manager and Chief documents. `measure`, `dataset`, and `measure-source` maintain [project measures](measures.md). `service` uses the [services that the User connected](connections.md), and `credential` lists and requests [saved keys](connections.md#saved-keys), and lets a running command read the keys that its stage declares. `attention` reads [historical attention](attention.md). `connection records` lists why live streams closed, by time and device (see [live updates](live-updates.md)). `connection records --failures` shows [reported failures](vps.md) across sources. The `--machine` and `--desktop` filters select one by name. `agent-sign-in` signs in one time for [agents on marked machines](agent-sign-ins.md). `project` and `machine` read and edit the catalog and the named destinations.
- **Skills and Worker types.** The server allows only the owner and the Chief to write through [`skill`](skills.md). A Manager can also save a [Worker type](worker-types.md), with `worker-type save` or `structure save`, but cannot delete one. `structure show` and `structure answer` are for a message that the owner typed at the proposal of a stage. Before an agent changes a skill, even through a preset, the owner must explicitly approve the exact change in chat.
- **The host.** `serve`, `restart`, `environment`, `executor`, and `stalls` run the server, the [machine executor](executor.md), and [environments](environments.md). Services and installers call them by name. `restart` asks the supervisor, over its local control socket, to replace the application.

## How reads and writes work

**The caller's own record is the default.** A Worker reads its own Ticket with `ticket show` and files proposals with `ticket propose`. Only the assigned Manager or The Boss gets a separate block of review questions. A Manager reads itself with `manager show`. Commands that change another record always name it.

**Every Ticket carries one need word.** It says what the Ticket waits on, and from whom: the owner to approve, answer, complete a stage, or reply; an agent holder to approve; or working, ready, blocked, errored, backlog, or done. It follows the server's group, except that an unread message can be the next need while work lists mark the row. Backlog and done win over every other fact, so a deferred or finished Ticket never reads as waiting on anyone. Human output shows the waits as `Owner: approve`, `Chief: approve`, or `Manager: approve`. `ticket list --needs` filters on the word. A Manager's counts use the same words and keep backlog and done in their own buckets.

Use `staff machine models MACHINE_ID` to see the enabled models on that machine. Each row shows the program, display name and model ID. Use the ID for Worker creation and `restart-worker`. Add `--json` for structured output. See [Conversations](conversations.md).

`ticket list` and `ticket show` report `ticket_status`, `machine_id`, and `blocked` in text and JSON. A blocker pauses approval. `ticket show` names active blockers and still flags an open request for an answer. Use `ticket list --machine-id ID --unblocked` to select Tickets on one machine with an explicit `blocked=false`. Both filters apply before pagination.

**Lists show live work by default and say what they left out.** `ticket list` shows Tickets that are neither backlogged nor done, ordered by need and then by recent activity. Done Tickets appear in order of completion, newest first. For older Tickets, Regular Staff uses the final approval time if available. Otherwise, it keeps the last update at upgrade as an estimate. `--backlog`, `--done`, or `--all` widen it, and a list of an archived Manager holds its open Tickets too, and its footer counts what it did not show. `manager list` shows active Managers and counts the settled and archived ones it left out. `--archived` shows the archived ones, and `--all` does not. Ticket and Manager lists include each recap and its age.

`staff agent list` names each conversation in the “agents working” count, even for Done Tickets and Tickets under settled Managers. It shows the Ticket, Manager, or Chief with its machine and current activity (`starting`, `working`, `waiting_for_you`, or `background`). Each row includes a background task count. The command lists each task and its age when known. Regular Staff cannot tell how long a task went without progress. Use `--json` for the response from `GET /api/navigation/view/working-agents`.

**Review is one read.** `review` lists one row for each [page of Review](review.md), so one for each person, in the [order of Review](review.md#the-order-that-the-boss-sets). The total includes skipped pages. Each row says why it waits. If the source is unreliable, the command reports that Review is unavailable.

**A show is a header and parts.** The caller names the parts to expand. The Ticket header leads with its need, Stage, review plan, next review and active blockers. `manager show` gives the purpose, the recap, the count of Tickets by need, and the page's read and edit commands.

**Read Ticket history.** `ticket history` shows visible messages oldest first and counts other events. A refused message appears once with “Not delivered” and the reason. Discarded messages say “Not delivered · no longer applicable”. Uncertain messages say “Delivery unconfirmed”. Use `--previous` for the previous conversation or `--json` for all events on the page.

**Open a named file.** `staff file get LINK` works the same on each machine, with the caller's own rights, for a `/files/...` link or the server's own path to that file. The copy goes into a new folder in the caller's temporary folder. An HTML page brings the pictures, styles, scripts and videos that it names from its own Ticket or home. The command asks only the Panels home, so a page cannot send it elsewhere. The page itself is not changed, so what it names by a full `/files/...` link does not load from the copy. Links to other pages and the imports inside scripts are not copied. One copy has a limit on its files and its size, and the command lists what it left out. If the named file does not open, the command says why and who can send it.

**Inspect a turn cancellation.** The owner and Chief can run `staff conversation cancellations CONVERSATION_ID`. The output gives the initiator, reason, turn, child, command, and outcome where available. Use `--json` for the full record, and `--limit` and `--offset` to page through older attempts.

**Find a message across conversations.** A Worker searches its own Ticket. The owner and Chief search all Tickets and the owner’s exchanges with the Chief and Managers. A Manager searches its own exchanges and the Tickets currently assigned to it. Search includes earlier linked conversations and finished Tickets. Deleted Tickets are outside its scope.

`staff conversation search --query 'release notes'` finds messages with both words and gives adjacent matches extra weight. Search ignores case. Use `--query '"release notes"'` to require the phrase or `--query 'relea*'` to match a prefix of at least three letters or digits. Plain English word queries also find other forms of a word. Relevance is the default and places exact word matches first. Use `--sort newest` to see the same matches by date.

Use `--from owner` to filter by sender role. Dates use UTC. `--since` includes the given date and `--before` excludes it. Repeat the query, filters, and sort with the returned `--cursor` to continue. `--limit` defaults to 30 and accepts 1 through 100. Each result starts with the UTC timestamp and shows an excerpt with the matching words marked.

Each result names the conversation and event sequence. For example, read sequence 25 with `staff api GET '/api/conversation/conversations/CONVERSATION_ID/history?before=26&limit=1' --json`. A busy response means another search is active. If a search reaches its eight-second limit, try a narrower date range.

**Plan reviews.** `ticket create` accepts a complete `stage_reviewers` plan instead of a ceiling. `ticket edit` changes the named stages. Each stage ID maps to the User, its direct supervisor, an [agent](tickets.md#an-agent-as-reviewer) or `null` for None. An agent is `{"kind":"agent","id":"BACKEND/MODEL/REASONING"}`. `ticket move-review` moves the review that waits now, with a note. `ticket show` includes the plan. Its `ceiling` and `ceiling_holder` summarize the next review for older clients. Done means No further review.

**Decisions pin what was read.** `ticket approve` keeps the plan. The optional `--ceiling` and `--holder` shortcut sets the [next review](tickets.md#reviewers-and-assignment). The legacy `none` ceiling selects the next stage. Use `done` for No further review. Only Brief approval accepts `--kickoff-title`. The approval and rename take effect together. `ticket approve --note TEXT` and `ticket send-back --message TEXT` carry instructions into the next Worker prompt. Both commands use the proposal ID from their own read or from `--proposal-id`.

`ticket edit` passes its JSON unchanged, except that it puts the HTML file of a new stage's design into it. `add_stages` and `remove_stages` [change the stages ahead](tickets.md#change-the-stages-ahead). The answer shows the stages before and after, and a refusal names each wrong stage. To change a settled field, the JSON must also carry `replaced_field_values`, the text that the edit replaces. Without it, or if that text changed since, the edit is refused.

`staff ticket show` always has a line for the last decision, and it says if there was a note. `staff ticket show --decision` gives the full note, who decided, the number of files and whether the message arrived, also after a conversation change. `staff ticket propose --read-note NUMBER` names a note that came during the turn. See [how a step is sent](worker-steps.md#how-a-step-is-sent).

**Creation validates the whole Ticket before one write.** `ticket create` sends one object to the same route as the browser. `ticket schema create` and `ticket schema edit` print the keys those objects accept, from the list the server validates with. A new Ticket starts from a preset or custom stages. `machine_id` chooses its destination from `machine list`, and omission selects the home. A machine rename never moves work. The owner can use `machine move-work MACHINE_ID` with `--ticket ID`, `--manager ID` or `--chief` for an explicit move. After a server move, `--everything` moves unfinished Tickets, active Managers and the Chief to the server's new machine. Blockers go in the object or later through `ticket block`.

**Follow a move.** `staff machine move-work` starts the same recorded move as the app. It prints the move ID and a command on standard error before it waits. If the command stops, the move continues. Run `staff machine follow-move MOVE_ID` to follow it or read its result later. Repeating the start command while that work moves to the same machine follows it. A different destination is refused. Both commands keep the final result on standard output. Use `--json` for one result or a batch of results. If any item fails, the command exits with code 1.

`manager create` accepts `--backend`, `--model`, and `--reasoning-effort` together. Without them, the new Manager uses the current Manager defaults. The Chief can update an existing Manager with `manager configure`; model and reasoning changes apply to the next message and leave a running turn alone.

A Manager or The Boss can use `schedule create` with a note or the same JSON as `ticket create`. `schedule list` shows the last result and next run. `schedule show` gives the full definition. `schedule edit` changes future runs. When the workflow changes, supply fresh choices for existing reviews and review questions. `schedule stop` removes the [schedule](managers.md#schedules).

Use `staff schedule guide` for [scheduled scripts](watches.md). Save a check with `staff schedule create Idle --script idle.mjs --every 5`, run `staff schedule test Idle`, then use `staff schedule on Idle`. The existing `watch` commands work on the same scripts.

Use `staff schedule list` for reminders, Worker starts, scripts and chart times. If names match, use `--kind` or the `--id` from `list --json`. Use `off` to pause, `on` to resume and `edit` to change the time. For a chart, give one daily time with `--at HH:MM`. Edit the source and its outputs in Measures.

Use `staff manager list` for the Managers who already work here. Use `staff manager ready list`, `staff manager ready show` and `staff manager ready hire` to find, read about and hire [ready Managers](managers.md#packages). A Manager uses `staff manager ready guide` and `staff manager ready draft` to share how it works. The User publishes the draft in the app. The Boss can publish it with `staff manager ready publish`.

When adding a second account, name both in one command, such as `staff account add claude Work --present-name Home`. For later accounts, omit `--present-name`.

`server/cli/user_commands.ts` holds the commands for the things that the User does with a button in the app, such as `account add`, `agent-program update`, `service connect`, `machine remove` or `notification set`. Each one is one request. The server accepts most of them only from the User or The Boss. A key never goes on the command line: it comes from stdin or from a file. There is no command for Dangerous mode, for the mode of an agent program, for an answer to an approval or for an update of Regular Staff itself. `schedule` and `watch list` take `--all`, and The Boss then sees and controls the schedules of all agents.

## One way to pass input

Text comes from stdin, from `--message TEXT`, or from `--body-file FILE`, where `-` also means stdin. The three `set`-style commands take `--value` instead of `--message`, because the text is a field value. JSON objects come from stdin or from `--input-json FILE`. `--json` only selects JSON output. More than one source, or empty text, is an error. A command that needs input never waits on a terminal: it fails and names the three ways to supply it.

## Help for the caller

Every command declares who it is for: a Worker on its own Ticket, a supervisor, everyone, data, configuration, The Boss, or the host. `staff --help` in an agent conversation prints a short card for that role, grouped by job, and names the other groups. With no agent role it prints every group. Each description is one line that says what the command does. `api` stays hidden.

## Removed names fail with their replacement

A conversation that started before a change still holds old skill text. So a removed command or option is not kept as an alias. It fails with one line that names its replacement, such as `Use: staff ticket propose < PROPOSAL_FILE`. The replacements come from one stated table of removed names. A wrong name that is not in the table lists the commands of its group, and may ask `Did you mean …?`. A guess by spelling is never printed as the replacement.

`staff skill check` reads the same command tree that the CLI declares, so a skill that names a removed command is reported.

A machine updates after the server, so for a time an older command line calls a newer server. The Ticket list route keeps the parameters that older command lines and the iPhone app send. For the minutes of an install, a newer command line can call an older server. A read that needs the newer server then refuses and says to run it again, rather than print an answer without the need word.

## What the CLI feeds

A Worker's proposal feeds the [proposal resolver](tickets.md#how-a-stage-advances). `send-message` feeds a conversation. Host commands feed the host. None of these are a side channel into a model: an agent learns something only when a prompt its conversation actually sent carries it.

## Decisions that shape it

- One set of writers. The CLI adds no rule of its own, so the browser and the command cannot disagree.
- The command line shows what the browser shows: the same need word and the same Review.
- Identity comes from the environment Regular Staff set, not from a flag the caller chooses.
- Old names fail loudly with their replacement instead of living on as aliases.

## Code

- `server/cli/main.ts`: the entry. `server/cli/commands.ts`: the command tree, with each command's audience. `server/cli/http.ts`: the HTTP client and launch credential.
- `server/navigation/views/logic.ts`: the need word, beside the browser's grouping.
- `server/lifecycle/control.ts`: the control socket and its messages.
- Each domain's `cli/` folder holds its own group, such as `server/connections/keys/cli/` and `server/measures/cli/`. The routes they call are in each domain's `routes.ts`.
- `server/skills/staleness.ts`: the skill check, which reads `create_commands`.

_Last verified: 2026-12-22._
