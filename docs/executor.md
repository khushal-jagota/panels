# Extra machines

Extra machines let Workers use files, apps, provider sign-ins, and permissions away from the home. The home keeps the authoritative Tickets, conversations, and work record. An extra machine does not become another Regular Staff server.

Linux x86_64 and Apple Silicon can each host the full Regular Staff home or join another home as a machine. The same message and attachment delivery contract applies with either kind of home.

Several machines can pull work from one home. Each Ticket names its destination. Each other conversation, such as the Chief or a Manager, records its machine when it starts, and a new conversation keeps the machine of the one it replaces. At install that machine is the server's machine. Every conversation runs through the machine code of its machine, and the server's own machine is no exception. One mark in the database says which machine is the home. A server move changes the mark, and everything that asks for the home reads it at that moment: updates, new work without a named machine, model lists and usage. The label on each Ticket that says whether it runs on the home follows after the switch, one Ticket at a time, so no Ticket can stop the switch. A label that fails is tried again, also at each start. A machine receives only work for its destination. If that machine is away, its work waits. There is no fallback destination and no direct path.

On both platforms, machine code uses the same pull link and Worker supervisor. It starts without the web app or its source files. The first-install command sets up the server and separate machine code at one revision. It connects the first machine automatically through the local executor link and marks it as the home. The join command adds another machine through its own credential. Enrollment screens remain outside this system.

The TypeScript Mac executor gives each new Worker its own launchd job. A saved job label identifies that launch through stop, crash cleanup, and executor recovery. A restart waits for the old job to disappear. After job removal, a best-effort sweep stops same-user tools that retain that job's environment marker. Tools can clear the marker, so the sweep logs this limit and never blocks restart. Historical records still use exact process birth evidence until their old launches retire. Linux retains its cgroup custody.

## The pieces

Each extra machine has its own credential, presence, command mailbox, and current process identity. Its journal and durable outbox remain on that machine. The home runs one executor owner for each registered destination through a shared registry.

```
 Extra machine A                           Home
  credential, lease ────────────────────▶  A presence and current process
  command poll ◀─────────────────────────  A command mailbox
  journal, results, outbox ──────────────▶  A assignments and receipts

 Extra machine B
  credential, lease ────────────────────▶  B presence and current process
  command poll ◀─────────────────────────  B command mailbox
  journal, results, outbox ──────────────▶  B assignments and receipts
                                            Tickets and conversation record
```

The server has no native launch fallback. It passes execution paths as values, and only the named machine checks those paths. Machine code owns provider logins, skill links, process supervision, workspace preparation, and removal. Every Worker receives instructions to load Regular Staff skills through its skill tool, on every backend and machine.

Each machine saves the server address, its durable identity, and the highest move number that it accepts. The first contact checks the server. Normal requests use the saved address and identity without a separate check. After a failed request, the next request checks the server again. The server refuses a different identity or move number before work. The machine refuses work from a different identity or an older move number. A normal answer can supply another HTTPS address, which the machine checks before use. The saved address survives service and runtime restarts on Linux and Apple Silicon.

A moved server opens only an address responder, and every machine follows its new address. [Moving the server](#moving-the-server) describes the move.

The extra machine opens every request. A lost connection does not lose ownership or decide whether work ran. Catalogs, update progress, files, and workspace access follow the authenticated destination too. Display names, icons, and colors do not grant authority.

Machine code asks for gzip on its large JSON reads: the command poll, agent reads, and cleanup state reads. Its size limits count the decoded bytes. Every other request, including files and updates, asks for the exact bytes, which file checks need.

An extra machine normally reaches the home at its trusted HTTPS origin, and the Tailscale login proves the request came through that ingress. Machine code can also run on the home's own machine and account. Then its home address is the local executor link: a socket file at `executor-link/server.sock` in the server's data folder, in a folder only that account can open. The link takes the place of the Tailscale login. It serves executor routes and the server identity check only, and it never grants owner authority. Machine code on the link keeps it while the server is active, and follows a new address only after a move. If the socket path is too long for the system, the server runs without the link and logs that. The machine credential still says which machine is asking. Before each connection, machine code checks that the folder and socket belong to its own account, so it knows the other side is the home (`server/core/http/executor_link.ts`, `server/executor/machine/transport/sessions.ts`).

An agent of machine code runs `panels` through its machine code. The home judges each request by the identity of that agent, with the same ordinary authority as for a local agent, so a Worker, a Manager and the Chief keep their commands on every machine. Ticket writes commit together with their receipt. For an agent message to the owner, home commits the visible message, retained files, and original receipt together. Receipt replay returns that same answer after later writes or a home restart. A message to an agent answers at acceptance too: home commits the full message, its files, its receipt, and the recipient's delivery obligation together, and the recipient delivers it afterwards. Neither kind waits for native conversation work. A dispatch reservation left from before delivery journals takes its answer from the recipient's conversation event with the same ID, and stays uncertain without one. Each other write gets one receipt too, and a lost reply leaves it uncertain: nothing repeats it. All machines belong to one owner. Machine isolation covers transport: commands, child authority, receipts, files, and workspaces. It does not change ordinary agent permissions.

Settings → Machines shows availability, current Worker activity, and Tickets that wait while a destination is away. Unknown activity stays unknown. A Ticket stores its destination as `machine_id`. Its `locale` is derived from it; see [Tickets](tickets.md).

## Credentials and the original Mac

The owner registers an extra destination from Settings → Machines (Add a machine) and obtains one join command and its private credential, both shown once. The page takes the home's trusted HTTPS origin from the home's own configuration and refuses to issue a command when none is set. The `panels machine join-command` command does the same for a terminal that has owner authority, and its `--home` also accepts the local executor link's socket path for a machine that joins on the home's own account. With `--server-machine` and no name, it issues a credential for the machine with the home mark instead of a new machine. That joins the machine code on an existing server's own machine, and it replaces any earlier home credential. The same command runs on a Linux x86_64 machine and on an Apple Silicon machine. It needs `curl` and Python 3.11.8 or newer. The command downloads the public setup script at the home's exact release revision. The script downloads the release's machine code for that system, installs it as a user service, and waits until the home accepts its lease. If a step fails, the setup removes what it made. On an Apple Silicon machine the machine code brings its own Node, and the service is a LaunchAgent. It starts a launcher app that the release signs with the project's Developer ID. macOS keys folder permissions on that identity, so the person who joins needs no signing identity, and permissions stay when a later release changes the launcher. The [installation notes](../ops/mac-executor/typescript-installation.md) give the fixed paths and the recovery steps. The command always names the trusted HTTPS origin or the local executor link of the same home that issues the credential. A credential permits executor requests for one destination. Replacing it invalidates the old credential. The home normally stores only a verifier. During the original Mac handover, it also keeps the pending credential until the handover closes.

The original Mac has a one-time transition from its existing authority. The first upgraded runtime requests its credential automatically and saves it privately before its work loops start. That runtime is an update trial, and the Mac supervisor keeps it only if it confirms in time. So the old authority stays open until the supervisor's decision to keep it is final: the supervisor's saved selection names this trial, and no attempt is pending. The runtime then sends a credentialed close request, and retries with backoff until the home accepts. That request closes the handover: the old authority closes permanently, and the pending secret is removed. That closure survives home restarts and migration replay.

Until the handover closes, the home accepts both the credential and the old authority. Every supervisor reverts only before its saved selection names the trial. So a trial that crashes, or whose confirmation misses the supervisor's window, falls back to a runtime that can still lease and report the revert. The fixed supervisor needed no change for this. Each start of an upgraded runtime asks for its credential before it uses its saved file. While the handover is open, the home returns its pending credential, or a new one after a home database restore. After closure, or when the home is unreachable, the Mac uses its saved file.

The home log records issuance and closure times with the executor incarnation.

Until the handover closes, the old trust proves the owner login and the claimed executor ID. It does not prove the physical device. Under the accepted transition exception, another device under that login can take the original Mac's one-time credential. The operator replacement command provides recovery. A lost reply or a crash before the private save permits another fetch of the same credential, including after a home restart. The home never silently issues another credential.

After the handover closes, every executor request needs the credential, including update requests. A previous runtime that lacks credential support cannot regain the old authority after rollback.

A home from before this rule closed the handover at the trial's credentialed "current" report, before the supervisor kept the trial. If that trial died or missed its window, the supervisor restored a runtime that the home refuses. A current home with a runtime from before the close request keeps the handover open until the Mac keeps a runtime that sends it.

## Starts and presence

Each machine has its own automatic-start capacity and pacing. These limits cover preparation and delivery until positive acceptance, not the number of running turns. Each machine keeps priority and one start slot for supervisors, and a supervisor start counts against its own machine. An away or occupied destination cannot consume another destination's start capacity.

Presence comes from leases, judged by the home clock. A silent machine becomes away. Its running Tickets pause in the home's view. The machine keeps its output and delivers all of it in order when it returns, however long it was away. Work never moves to another destination because a lease expires.

A lease reads pending work and the current cleanup evidence. After a lease, machine code asks the home for the state of its Ticket folders. It asks at most once a minute while the list of folders stays the same, and at once when the list changes. Before cleanup acts, it reads fresh states. A folder that holds only `logs` is not listed, because cleanup keeps it whatever its state. With no folder listed, it makes no read. Once a minute, it also asks which of its Manager folders belong to deleted Managers. The home names a Manager only if its record shows a run, the Manager is gone, and no process of it is open on that machine. The record of runs and the Managers are in one database, so a restored backup cannot make a Manager look deleted only because it lacks it. Machine code asks again before each removal. It keeps the folder if the home does not know the ID, does not answer, or is too old for the question. It never asks about folders that the home itself serves. The home names a Manager if it ran on any machine, not only on the one that asks. On a machine that was the home before, an old server folder keeps its copy if machine code does not work in it. The slower workspace maintenance pass refreshes retained history. Startup and explicit Worker actions still refresh their cleanup evidence directly.

On each machine, background and start-time cleanup refreshes run in order. A start checks its Ticket after any older refresh has finished, so an older scan cannot replace its newer evidence. Native child starts and mailbox polling remain independent of that reconciliation.

A lease that names another machine's running or waiting work is refused. A cleanup record is different: it can stay on a machine after its Ticket moved away. The home accepts that lease, logs the record and shows it for that machine in Settings → Machines, because an old process may still run there. The record never proves that work stopped. While any machine holds one, also a machine that is away, Recheck Worker cleanup reports that cleanup is not complete. A restart asks only the machine where the Ticket runs now.

Each machine has one current process incarnation. A restart replaces only that machine's old incarnation. The home refuses stale process requests. It retires the old process’s open work and checks the interrupted turn’s saved answer IDs for replies the agent can miss. The new process can replay its own machine's retained output under the existing assignments. It cannot replay another machine's output.

The installed supervisor writes UTC on each machine log line. The automatic update replaces that supervisor on Mac and Linux. It needs no reinstall.

The timeline marks a planned update on both the stop and restart. A failed service start can leave a local marker before the queue opens. The next launch reports that failure. Failures before the service entry point, an unwritable state folder or an abrupt exit can leave no record.

The machine also reports service stops and restarts, Worker start and stop failures, and failed commands. It sends a short reason without messages, file contents, secrets or home paths. Repeats share a count. Reports wait on disk during an outage and never hold up work. See [Diagnostics](vps.md).

## Commands and output

Commands wait in the home's durable mailbox until their destination fetches them. A prompt stays pending and its conversation stays busy until the native agent accepts it. Mailbox placement alone does not establish delivery. The executor journals a command before it runs it. A duplicate returns its saved result instead of another execution. Journal tombstones prevent repetition after a home database restore. Commands for one conversation retain their order. Different conversations can progress independently.

The machine compacts each command after the home acknowledges its result and required outputs are published. It retains start and stop records for cleanup. At upgrade, the journal compacts older eligible records in small batches and saves its progress across restarts.

At the first cleanup check, the journal thread indexes starts by Ticket and stops by exact agent identity. It reads the stored supervision field before any wire defaults apply. The thread updates the index after each committed delivery and reads current results on each check. Only cleanup facts leave the thread during these checks. A restart also looks for an exact stop when the start is gone.

The machine remembers which Ticket owns each unique process file and reads matching or unknown files. A bad record leaves other evidence intact. The refusal and the log name the command or file. If the machine can identify its Ticket, only that Ticket waits. If it cannot, every Worker start waits until the machine can prove cleanup.

When a backend's initialization times out on a machine, the executor keeps the waiting prompt in order and makes a bounded attempt to start a fresh child. It first stops the failed child. If startup still fails, or the kill cannot be sent, it reports the failure instead of risking a second child. It never retries a prompt that may have reached an agent.

The outbox saves each durable event before delivery. Each conversation sends its numbered items in order. The home commits each item and its receipt together. It lets other work run between the items of one batch. When the server stops, it starts no further item, returns the receipts of the saved ones, and the machine sends the rest again. A duplicate receives the stored receipt. The home checks each sender against its own machine, including message delivery and duplicate receipts.

For a machine’s send to Chief, the home allows 15 seconds to take custody. If this wait expires, the sender receives a saved refusal and can send again. The expired attempt cannot enter Chief’s conversation. The sender’s next item can proceed, and a replay receives the saved result.

A synthetic prompt failure names its outcome. When a definite refusal belongs to a reserved prompt, the home records its receipt without waiting for that prompt. The prompt owner records the outcome and still waits for exact-child stop proof before a replacement starts. Uncertain failures retain the ordinary ordering. The home retains the synthetic receipt by submission identity, so a regenerated event cannot apply twice. Failures already recorded by an older executor remain unmarked, including after replay, because their delivery cannot be inferred safely.

During a home update trial, the home defers new result receipts. Extra machines retain output until the healthy home or restored previous home accepts it. A rollback never removes an accepted result from that boundary.

Agent text deltas, tool progress, finished messages, and lifecycle events enter the same ordered outbox before delivery. The home presents text deltas and progress as transient updates, while completed messages and lifecycle events form the historical record. The machine retries a failed item for seven minutes of contact with the home, so one bad item never holds later ones. Only time between accepted leases counts. An absence, a sleep, a stopped home or a home that is closed for an update adds nothing, and a restart keeps the time already used. After a failure, the first waiting item goes alone, so it cannot take good items with it. When its time is used, the machine sets the item aside and tells the home once. The conversation then says that output is missing, or that the agent asked something that did not arrive. A lost turn end ends its turn as failed. If the home cannot take that report either, the failure shows only in the machine's local status and log. The machine keeps the content. Conversations share delivery capacity fairly. Native command failures also reach the conversation core directly, so artifact delays cannot leave a failed turn active. A native refusal to steer into an absent turn does not end the turn at once, because the agent's real ending can still be on its way through the outbox. The home waits 60 seconds. If no ending arrives, it ends the turn as completed and keeps the turn's late closing events.

Ticket files travel apart from items. An item never carries a file and never waits for one, so a message that links a new file can arrive a few seconds before the file does. After each item and at each start, the executor compares the Ticket's `artifacts/` folder with the versions the home confirmed. It sends each new or changed file once and removes each file the folder no longer has. A machine can send up to two Ticket files at once. Tickets with files ready take turns as slots open. A Ticket finishes its removals before it sends uploads for that pass, and the next pass waits for those uploads. A failed upload retries without delay to any item or to the other files. Before a Ticket moves, its old machine sends the files that are still waiting, ahead of other Tickets' files. The home asks before it stops the Worker, and again after the stop for the last files. The wait goes on while files still arrive, for at most 30 minutes. If the same file fails twice during the move, or fails and nothing moves, the move is refused, and the reason names that file. A refusal before the stop leaves the Worker as it was. The home accepts a file only for a Ticket or a Manager that runs on the sending machine now, checks its bytes on a separate thread, and then puts it in the Ticket's served folder. A refused file stays on its machine's disk under the normal cleanup rules. It is sent again only after it changes or machine code restarts. A file that was refused because its Ticket ran on another machine is tried again at the next comparison. A removal applies only to the version that the machine sent, so a newer file from another machine stays. A matching digest does not grant another machine access.

### Files of a moved Ticket

A Ticket's `artifacts/` and `logs/` folders go with it. The home marks the Ticket when it moves. While the mark stands, the home takes no file and no removal from the new machine, so an older copy there cannot replace a newer file. Each start of the Worker, and each command run, first brings the files that the home serves. The mark goes when they are all there. If a Worker start and a command run of one move ask at the same time, the second waits, and the files come once. A later move back brings them again. The machine checks each file beside the Ticket's folders and swaps the folders only when the set is complete.

If a file does not come, the Worker does not start and the failed start names the file. Every later start tries again, and it keeps the files that already arrived. A file that is already on the machine is used where it is, so it needs no download and no second place on the disk. Some files can never arrive: the home cannot read them, they are links, or the machine cannot take their name or size. They do not stop the start. The first message to the Worker names them and says what to do.

If the Ticket ran on the machine before, files that differ from the home's copy go to `earlier-files/` in the Ticket folder. A file that the machine cannot check or remove stays there too. They stay on that machine, and the first message to the Worker names the folder. Normal cleanup removes them with the rest of the folder.

The result of a move names the files that stay behind: those that the old machine did not send, and those that the home cannot send on. The page keeps that result until the person opens it. The new Worker gets the same words with its first message. The home keeps them until then, so they also go on with a further move. The private checkout, its record in `logs/` and other files never move. A move to machine code that cannot bring files is refused before the Worker stops. A machine that never sent a Ticket's files, as after a server move, first asks which files the home has and sends only the others. If the home gives no such list, the machine sends them all.

### The home of a moved Manager or Chief

The whole home folder goes with a Manager or the Chief: all files, folders and links, with their dates and the right to run scripts. The new machine has it before the first turn. The old machine sends a list of the home, and the server says which files it does not have. The server uses its own served copy where it can, as after a server move, so only the other files travel. The old machine does this once while the agent works. It does it again after the stop, for the last changes. That second list decides what arrives.

Each check that can refuse a move comes before the stop. The move names the files that cannot go: files that the old machine cannot read, names that are too long for the new machine, names with a backslash or a percent code, top names that a move uses itself, such as `earlier-files` in any capital letters, and names that the new machine cannot tell apart. It also checks the free space on the server and on the new machine. Sockets, pipes and other special files stay behind, and the first message names them. Both machines need machine code that can move homes. If one does not have it, the move is refused. A move that fails after the stop leaves the agent on the old machine with its home, and the next message starts it there. If the old machine has no folder for the agent, the move goes on and says so.

Until the home arrives, the server keeps it in `data/moving-homes/`, outside the served folders. Only the machine that runs the agent can read it. The browser, the command line and other machines cannot. The server removes it when the new machine has the home or when the Manager is deleted, and it keeps no copy. A server move is refused until then, and its message names each agent and machine. A home does not leave its machine while a server move runs. A large home can take hours on a slow line: the old machine has 30 minutes from the last bytes that came, not from the start. While the home is on its way, the server takes no artifact from the new machine. If the agent moves again before that, the server's complete copy is the source.

The server and the new machine refuse a list with a path outside the home, or below something that the list does not name as a folder. The new machine builds the home beside the old content and swaps it only when it is complete. If a file does not come, the agent does not start, and the failed start names the file. The same move or a new message tries again and keeps what arrived. Files that were in the folder before and differ go to `earlier-files/`. That folder stays on its machine, and the server does not serve it. The home on the old machine stays as it is.

Panels does not change the text of a home. The first message gives the old and the new path, and asks the agent to correct its own files. Links keep their exact target. The message names each link that leads nowhere on the new machine.

Machine code that was installed with its server uses the server's served folders for Tickets, Managers, and the Chief, on the local executor link. A work folder there is also its served folder, so each file is stored once and machine code sends no files. The folders keep the paths that they had before machine code ran them, so agent sessions resume in the same place. The folders of other machines' work hold only served files, and machine code leaves them alone. A machine that joined keeps its own folders, also after a server moves to it. It sends a Ticket's or a Manager's `artifacts/` folder to the server. The Chief sends nothing, so the server serves only the Chief home in its own data folder.

A Manager or the Chief puts a named file into a Mac Ticket with `panels send-message --ticket TICKET_ID --file PATH`. Repeat `--file` for more files. The home keeps each file with the message, and the Mac executor downloads it before it delivers the prompt. The prompt names each file and its local path. The file is not in the Ticket's `artifacts/` folder, because that folder syncs only to the home. A Worker fetches a file that the home serves with [`panels file get`](cli.md), which passes the file in parts through the ordinary read relay. The [shared attachment policy](conversations.md#attachments-in-composers) applies to these files.

Each Worker uses its own local Ticket workspace. The executor transfers prompts, skills, and the Ticket's `artifacts/` and `logs/` folders. It does not transfer the private worktree, its dependencies, or any other file in the Ticket folder. The home withholds cleanup permission while work runs, even for a copy that contains only artifacts. See [Ticket workspaces](environments.md#ticket-scratch).

Agents can send a proposal back with `panels ticket send-back TICKET_ID` and guidance
on stdin, from `--message TEXT`, or from `--body-file PATH`. The executor
saves the submission without a question to Home. A Home that does not know a command
refuses it and asks for an update.

A relayed command is one that Home runs through its ordinary route, such as a decision or a
Worker restart. If it does not reach Home within 10 minutes, it does not run: the executor
sends it as refused, and the conversation shows that. Messages, new Tickets, proposals, Ticket
edits and blockers have no such limit.

Home checks the sender's current assignment and ordinary Ticket authority, then uses
the same send-back resolver as the direct CLI. Guidance enters the Worker's prompt
through the existing delivery path. The decision and receipt commit together. A lost
reply can return the original receipt through `panels executor retry SUBMISSION_ID`.
Mac and Linux receive this support through their versioned runtime update channel,
which preserves their journals and outboxes.

Machine code also owns provider sign-in, allowance reads, and application previews. Backend cards and actions select one machine. Provider credentials stay on that machine. Preview traffic reaches the reader through the server's existing HTTPS address and a restricted connection that machine code opens. HTTP streams and WebSockets use that connection. Native process checks stay with the application. See [Previews](previews.md) and [Usage](usage.md).

After a server move, the owner or Chief can separately choose “Move everything” to its new machine. This moves unfinished Tickets, active Managers and the Chief through the ordinary [work move rule](tickets.md#where-the-worker-runs). Each gets a fresh conversation from its record. The old machine stays attached and keeps its work folders. A Manager or the Chief gets [its whole home](#the-home-of-a-moved-manager-or-chief) on the new machine. Each item shows its progress and final result, so a partial move does not look complete. The owner can leave and return while the batch runs.

A machine that supports preparation for attachment steers advertises it in its lease. Home asks that machine to verify the files before it sends the steer to the exact active turn. The file transfer uses the existing authenticated input route and runs outside the native command queue. Older machines keep the ordinary held path for attachments.

## Command runs

A command stage runs one shell command for a Ticket on the Ticket's machine. The home puts the run in that machine's mailbox with the command text, a time limit and a context. A machine that is away gets it when it returns. The home refuses a run for a machine whose code does not say that it supports runs, and that machine keeps all its agent work. The home Ticket uses the same path through the home's own machine code.

Machine code prepares the Ticket workspace as a Worker start does, then runs the command in `worktree/` under the Worker supervisor. The run has its own supervisor record, so it never stops or replaces the Ticket's Worker. Machine code writes a context file for the command and names it in `PANELS_COMMAND_CONTEXT`. The file holds the home's context and this machine's paths. A run has its own temporary folder and the shared npm cache, as a Worker does. Machine code removes its own settings from the command's environment, so neither file nor environment carries a secret.

Each run keeps a record in the Ticket's `artifacts/command-runs/<attempt>/`. The record holds the command text, the start and end times, the ending, the exit status, the output (`output.md`), the last part of standard error (`log.txt`) and the head commit at the start and the end. When the two head commits differ, the result says that the checkout changed. The result carries the last lines of `log.txt`, and the output up to 256 KB. A larger output carries its first part, says that it was cut and links `output.md`. Machine code reports facts: the command exited with a status, ran past its time limit, was stopped, was interrupted, could not run, or was never started. The home decides what they mean.

The result goes through the ordered outbox on its own stream, keyed by the attempt. The home accepts it once and gives it to the Ticket core in the same transaction, which decides what the run means for its stage (see [Worker steps](worker-steps.md#command-stages)). Until the core's receiver is bound at startup, the machine keeps the result. The journal owes every run one result. If machine code restarts during a run, its next start reports the run as interrupted, or sends again the result that the run record already holds. If no machine process took a run, the home ends it as not started, and the step is due again. A machine code update waits for running commands, as it waits for agent turns. A stop goes through the mailbox. A run that no machine process took yet ends at once as stopped.

The command's `PATH` holds the release's `panels` and the machine's agent CLIs, so a stage can call a [ready command](worker-steps.md#ready-commands) by name. A ready command needs no other delivery.

A `panels` call from a running command has its own identity, the Ticket and the attempt. Machine code lets one request through with it: `panels credential read`, which asks the home for one key by name (see [Credentials](credentials.md#keys-for-command-runs)). It refuses every other request. Machine code keeps each key value that it passed to a run, in memory only. It writes `[redacted:NAME]` in its place in `output.md` and `log.txt`, so the result and the proposal body never hold it either.

## Restarts and recovery

A graceful server restart leaves machine code and its current agent turns alive, including machine code on the server’s own machine. The server preserves mailboxes, assignments, results, and receipts, then adopts the same remote children. Pending prompts remain busy until their existing native result arrives. Neither path sends the prompt again.

Agent commands wait through a server pause of up to five minutes, with two additional minutes for reconnection and the response. Reads retry transient connection failures. Writes retain their original submission identity and return the saved receipt. The server retains admitted generic requests through their final response and receipt before graceful shutdown completes. After a forced kill, a generic relayed write without a committed final receipt remains unconfirmed, even if its effect occurred. It is never executed again.

Machine code retains output and events during the pause and delivers them in order after reconnection. A command that an agent sent before a longer absence can therefore take effect after it. A timeout does not prove that a write failed.

An executor restart preserves its journal and outbox. The home separates commands that never ran from uncertain deliveries. It waits for each affected conversation's retained output before recovery. Proven undelivered prompts can start afresh. Other interrupted turns recover as after a deploy: a Ticket resumes its step, and another conversation receives the recovery prompt. A timeout alone never proves refusal or process termination.

Each executor uses the shared Worker supervisor. It records exact process ownership and retains cleanup fences when termination remains unknown. Each machine stops only its own processes. On Mac, the supervisor can still check and stop its launchd jobs after the executor stops new work.

A stop ends with a kill of everything that the agent started: the cgroup on Linux, the launchd job on Mac. The kill goes out even when a check of the processes fails. Once the system accepts it, the stop is done and the owner can start a new agent. A killed process runs no more code of its own, but it can hang in the kernel. Machine code saves the accepted kill and looks once a minute until the process is gone, also after a restart. Until then the old scratch folder stays. A Git lock file that the old agent left also stays. The new agent sees Git's own message about it.

If the kill cannot be sent, only the owner waits: one Ticket, The Boss, one Manager, one other conversation or one command run. Machine code tries again after 5 seconds, then less often, up to once a minute. A start that failed reports its failure at once, so it does not hold a start place. Machine code continues the stop and tells the home when the kill is sent. When the process of a command is gone, its result goes out after one try of the cleanup, also after a stop or at the time limit. Only a command whose process still lives waits for its kill. Settings → Machines shows that owner and the reason. Every other agent continues. A process number alone never gives the right to stop anything. The record names the machine, its start, and the exact birth time of the process, its cgroup or its launchd job.

Machine code still ends all its work when something that all agents share fails: its saved queue, file worker, skill publisher, model list store, or one of its connection loops. If it cannot finish in 45 seconds, for example because a killed process hangs, it exits anyway and the next machine code continues the cleanup.

## Moving the server

The owner and Chief can move the server to another attached machine. The owner uses Settings → Machines → "Move the server here", with the new server's HTTPS address and its port on that machine. The owner supplies the network route and certificate. Regular Staff checks the address before the switch. A move back to an earlier machine is the same action.

```
 Old server                               New machine (its machine code)
 refuses while an update runs
 package for the new machine ───────────▶ copies the state files (old server still runs)
 PAUSE: writes held, machines keep output
 database copy, changed files ──────────▶ checks every file against the checksum list
                                          installs the server around the copy, held
                                          checks database, health, and a test job
 SWITCH ◀──── checked ────────────────── new server takes move number + 1
 answers with the new address only        machine code changes to its local link
```

The old server leads the run and keeps it in `move-attempt.json`, outside the database. Links and special files below `files/` are not copied. After the switch, Settings → Machines says how many stayed on the old machine and names the first 20, until the next restart. It gets the sealed server package for the new machine's system at its own revision: first from its package cache in `server-move/packages/`, otherwise from the release. A saved package that fails its checks is replaced by a new download. The new machine first looks for a server that is already installed there and for the port. Another server, a busy port or a folder path that is too long for the local link ends the move before any download. For a busy port, the reason names one that is free. A move starts only when no update runs, and no update starts during a move. Each move ends. The new machine sends a lost failure report again at its next check-in. Before the pause, the old server ends the move when that machine asks for nothing and takes no byte for 15 minutes. It counts only the time that it is awake itself. A machine that wakes after that gets nothing more, and it removes its copy. The pause uses the same write gate as an update and ends within five minutes, because agent commands wait that long for the server. Agent output waits on the machine for any absence, and goes out in order when the machine is back. The limit counts from the moment writes close. A separate process makes the database copy and the checksum list, so the server can stop a slow one at the limit and open writes at once.

The new server starts held: it answers its health check, the server link and the local executor link, and does no other work. It switches only after four checks pass: every file matches the list, the database is whole at the same schema revision, the server is healthy at the revision, and the machine code on that machine got and answered a test job over the new server's local link. The old server then checks that the address answers for the same server, writes its point of no return, and lets the new server take the next move number and the Home mark. Until that point, any failure removes the new copy and lifts the pause, and a restart of the old server ends the run the same way. After it, a restart of either server finishes the switch.

A moved server opens only an address responder. It does not initialize the conversation record, recover updates, or start work services. Every machine follows the new address. The old server folder stays on disk. Machine code on the old machine keeps its work folders in that folder, so its Tickets, the Chief and the Managers continue there with their sessions. It saves that folder choice, and from then on sends Ticket and Manager files as every other machine does. Database writes that the old server makes after its copy, such as leases, stay with the old copy. Its stall watchdog stays quiet.

A move back leaves the old server folder as it is, because Tickets still live in it. The new server goes into the next free folder, such as `PanelsHome-2` on a Mac or `panels-home-2` on Linux, with a service name of its own. The machine permits this only if the database in each server folder there says that this same server moved away. This includes the folder of its first server, wherever that is. An old server that was down at the switch does not know yet that it moved, so the refusal asks the person to start it once. It reads that database and changes nothing. The old server keeps its port for its answers, so the new one needs a different port. After the switch, the `panels` command that the installer wrote on that machine opens the new server. A command that a person wrote stays as it is. If it still opens the old server, Settings → Machines says so with its path until the next restart, and the machine logs it. The work folders of the machine stay in the old folder, and its files travel to the new server like those of every other machine.

## Removing a machine

Settings → Machines has a page for each machine, with Remove in the form of Devices. The home has no Remove. An unfinished “Add a machine” goes at once, and its join command stops working. `server/machines/removal.ts` holds both ways out of the list.

**A machine that answers.** Open Tickets, Managers and the Chief that live there must move first, and the page names them. Then the machine looks for work that nobody else has: work that is not pushed, files that the home did not take, `earlier-files/`, a home that did not go whole to another machine, and an old server that did not move to the present home. If it finds some, or cannot check it, nothing is removed and the page names each place. A working agent also stops the check. Without such work, the home marks the machine as removed.

**A machine that is away.** “This machine is gone” is only for a person to say. The home never decides it from silence. One write records the new machine of all its work and closes the lost machine, so no moment has two machines at work on one Ticket. A Ticket starts from its branch on origin when the home finds it there. A home that never reached the lost machine is still complete at the server and goes to the new one. A home that was only there is lost, and the confirm says so. Messages of a person that never left the server go to the new conversation. One that possibly arrived keeps the sign of an uncertain delivery and is not sent again. Each sender agent hears that its waiting message was discarded.

**What the machine does.** The home answers each request of a removed machine with 410 `machine_removed`, at the check of its credential. The machine believes this only from the server that it knows: the same server ID, an active server, no older move number and no redirect. A refused credential removes nothing. The machine then writes `removal.json`, stops everything and starts no agent again, also after a restart. It looks for work that nobody else has. If there is some, it keeps everything, sends the list, and looks again every ten minutes. This list is the only thing that the home takes from it, and Machines shows it until it is empty. If there is none, the machine asks the server once more and removes its start file, app, folders, skill links, simulators, scratch folder and any old server folder with its backups. The person's files, the agents and their sign-ins, and Tailscale stay. The Mac app is a device and has its own Remove.

The row of a removed machine stays for the history, so old Tickets keep its name. A done Ticket on it takes new messages only after a move. If a restored database lists the machine again, a machine that still keeps work goes back to normal. Machine code from before this feature starts no work after its removal, but it cannot remove itself.

A lost machine that still runs without a connection can go on and can push. Nothing at the home can stop that.

## Updates and health

Extra machines never hold the home update. The home asks them nothing before it installs, and their Workers keep running.

After the Manager ID cutover, a machine must advertise workspace handoff support before it opens a Manager workspace. For migrated Managers, the start carries the previous ID so the private workspace keeps its exact path and session cursor. Former homes use their saved path for those sessions and put new workspaces in `managers`. File sync publishes under the current ID and keeps its private inventory tied to the workspace. A start defers if it cannot identify the existing workspace for a saved session.

Each machine updates itself once the home runs the new release and its machine payload changes. A content identity separates machine bytes from the release revision. A machine with the same payload reports the update as current without a restart. Older runtimes retain their existing revision check. It downloads the runtime while its Workers still run, and a newer target replaces a download in progress. The replacement is an ordinary executor restart: shutdown stops each Worker within a fixed limit by its launchd job or cgroup. It never waits for proof that a Worker ended, for outbox delivery, or for the home to answer. If shutdown fails or outlasts its hard limit, the runtime exits anyway and the next runtime stops what remains. The replacement is a new process incarnation with the same journal and outbox, so the home recovers interrupted turns as after any executor restart.

A runtime that fails to download or to confirm its connection stays failed for that request, and the previous runtime keeps working.

A machine update replaces the startup service, supervisor, and runtime together. On Mac it also installs the signed launcher. The existing runtime passes the verified release to a separate update job. That job stops the old service and starts a trial through the new service. The new supervisor must confirm a fresh authenticated lease before it admits work. A failed trial restores the previous service, launcher, and runtime. A first move from Apple Development to Developer ID can require macOS consent again. Later Mac updates preserve the signing team and designated requirement. The data folder retains journals, outboxes, credentials, files, and logs across updates. Before a supported executor exits, the home saves permission for the exact request and verified archive. The machine can confirm that trial after the home restarts with a newer offer. The home defers another activation for that machine until the trial completes, rolls back, or expires. Other machines and the home update continue. Update offers and progress belong to the requesting destination. Each executor reports its platform with authenticated requests. Update offers select an archive for that platform and the executor role. Content-addressed archives can share storage without sharing update authority. Linux archive downloads start only for registered Linux machines. Their failures do not block home or Mac updates. The home remembers rejected archive bytes for its process lifetime. The home retains two Linux archives.

Releases ship the TypeScript Mac executor with its own Node runtime. Its first installation on a Mac is a separate owner action, by the [installation runbook](../ops/mac-executor/typescript-installation.md).

The executor and home share a driver list. Each driver defines how to launch, list models and find the provider home and skills folder. The executor starts its skill publisher before accepting work. Only the publisher installs the requested links at launch. It can create the skills folder inside an existing provider home. A start or model list request for a backend the machine has no driver for is refused with that reason. It never falls back to another backend.

The home and executor use protocol 28. The home also accepts the protocol one version below and one above, which is what an adjacent release can speak. Each side ignores message fields it does not know. A turn ending may say whether its child can take another prompt; a Mac that leaves this out means the child is reusable. It may also say that the tool cannot use the model. The backend key on the wire can be any driver slug. Each lease lists the driver kinds its machine runs. A machine that lists none runs no backend. The home refuses a remote start for a backend its machine does not run before anything reaches the mailbox, and asks a returning machine for model lists only for the backends it runs. An executor further away receives refusal with its update offer. Before the original credential handover, its existing authority still permits its recovery update. After handover, updates require its credential too. See the [Mac installation runbook](../ops/mac-executor/typescript-installation.md) or [Linux installation runbook](../ops/linux-executor/installation.md).

The stall checker watches outstanding waits. Each machine's presence clock controls waits that depend on that machine. A sleeping machine does not accrue another machine's awake time. Home-only waits use elapsed home time. The separate watchdog can alarm when the server's own checker stops.

Presence cannot distinguish a sleeping machine from a stuck process that sends no leases. Long model silence can resemble a stalled turn. Home restarts can lose some accumulated presence time. Physical sleep, power loss, permissions, and native process cleanup need checks on the actual machine.

## Cost and storage

The home retains a bounded set of database connections across machines for frequent runtime requests. If all retained connections are in use, an operation opens and closes a temporary connection. It never waits for a pool slot. Each operation retains its own transaction and commit participants. Shutdown closes retained connections.

Credentials, presence, catalogs, and runtime owners grow with machine count. Journals, command tombstones, incarnation records, and receipts grow with work history because duplicate protection requires them.

Leases carry one machine's bounded state and update offer. Command polls carry a bounded page of that machine's mailbox. Idle polls do not acquire the database write lock. Polls do not transfer the machine inventory or completed command history. Admission follows pending reservations, and health checks follow machines and outstanding waits.

## Code

- `server/executor/`: shared protocol, registry, transport, journals, mailboxes, files, and replay.
- `server/executor/machine/`: the TypeScript executor for every machine kind, and its packaging. Installed machines start from `server/executor/mac/entrypoint.ts`, so that one file keeps its old path.
- `server/command_runs/`: command runs. `machine.ts` runs them on a machine, and `home.ts` records them and takes their results on the home.
- `server/machines/`: destinations and credentials.
- `server/server_link/`: server identity, address checks, and the machine’s durable move floor.
- `server/server_move/`: the move run on both servers. `server/executor/machine/server_move/`: its steps on the new machine. `server/installation/move.ts`: the installer's move mode.
- `server/conversation/start_admission/`: automatic-start capacity and pacing.
- `server/conversation/deploy_interruptions/`: retained adoption and interrupted-turn recovery.
- `server/stalls/`: wait checks and watchdog.
- `server/environments/linux_executor/`: Linux executor archive, installation, systemd user service, and private enrollment entry.
- `server/environments/updates/machine/`: shared destination-specific executor offers and archive cache.

_Last verified: 2026-12-22._
