# Worker steps

A Worker step is one prompt that asks a Ticket's Worker to fill the current stage, or to revise a proposal that was sent back. On a [command stage](#command-stages), the step is one run of the stage's command instead. Each open attempt has a step-opener [need](needs.md), and the mover carries it out. The job is narrow: notice that a Ticket is ready, start its queued attempt, and send that prompt into the Ticket's conversation. It does not watch the turn, decide the proposal, or advance the stage.

## What it is made of

- **The readiness decision.** A read-only check of one Ticket that answers whether a step may start now, or names the reason it may not.
- **The Step Attempt.** One try at one stage. It is queued, active, waiting, errored or closed. A Ticket has at most one open attempt.
- **The mover.** A background pass that finds ready Tickets, starts their queued attempts and sends the openers. See [Needs and the mover](needs.md).

```
 change signal or timer
          │
          ▼
 readiness ──no──► skip
          │yes
 one guarded write: queued attempt becomes active
          │
          ▼
 send the opener in Queue mode ──► fate decides the attempt
```

## When a Ticket is ready

All of these must hold:

- It is not backlogged, and its Manager is not archived.
- It can run here: its stable destination names the home, or its registered extra destination has a present [executor](executor.md). Away work waits with its machine name.
- The stage is not terminal and has a field for the Worker to fill.
- The Ticket's status is empty. That one check keeps out parked proposals, blockers, an active attempt, and errors.
- The Ticket has a queued attempt. A waiting attempt already had its opener.
- The Ticket's model is enabled. A disabled model shows as the blocker until it is enabled or the choice changes. See [Usage](usage.md).

The Reviewer determines what happens after a proposal. A Worker can start the stage before review. Manager settlement does not gate a step either.

A busy conversation does not hold a step back. A decision with a note joins the turn that already runs. The conversation holds any other opener until the turn ends. If the attempt ends or the Ticket pauses while its opener waits, delivery drops the opener when that turn ends. The loop keeps one hand-over per Ticket in flight, with no per-machine hand-over limit.

A start place is only for the start of an agent program, so that a machine that comes back does not start all its waiting work at once. A message to a program that already runs needs no place. A decision of the User starts at once and still counts, so automatic starts wait for it. A decision that waited for an absent machine goes through the line when the machine returns, in front of automatic starts.

Automatic starts share one gate with supervisor notices and recovery notices. Each destination has its own pacing and pending capacity. Each destination reserves capacity for the Chief and Managers that run there. A busy or absent destination cannot consume another destination's permits.

Positive agent activity, a definite refusal or any end of the turn releases a slot. A wire write or a local queue position alone does not prove acceptance. A start that already has its turn keeps its slot while its machine is away, also across a home restart, so the starts that wait in the machine's mailbox go first when it returns. At dequeue, a combined prompt takes one slot. Active turns have no limit from this gate. A slot that stays taken for 20 minutes gets one line in the server log. Time alone never releases it.

A message behind a busy turn or a quarantine holds no slot. It asks for one only if it must start a program. The oldest waiting start goes first, but only while it still asks: one that did not ask since the last pass holds up nobody. A deferred preparation loses its place when its Ticket no longer meets readiness.

Automatic admission carries the same stable machine ID as the Ticket. A rename never changes a deferred start or attempt. Slots belong to one machine, so an absent executor holds none of another. Its pending starts retain their attempts and command identities until receipts and ownership evidence settle them. Control commands can pass unfetched deferred work without a new prompt or a change to conversation order.

## How a step is sent

Regular Staff saves the decision and opens a step in one write. Review returns once that write commits. The step opener carries the full attributed guidance and its attachments. With a running Worker, the opener of a decision with a note uses Steer. It is the same for an approval and a send-back. With an idle Worker, it starts the next step. If a steer must wait, the same prompt remains in the queue.

A send back opens a [new round of the stage](tickets.md). Its step stays queued until the mover has copied the files of the old proposal.

When the User asks to talk or holds a proposal, the Worker discusses it in chat and ends the turn without filing. Its message appears in Review. Its recap starts with “Waiting for the User to reply about” and names the topic. On the web and Mac, this prefix on a current recap changes Idle to Needs your answer in the chat bar, even after the User reads the message. A partial reply does not end the discussion. The Worker updates the recap and resumes when the User clearly agrees on the way forward or asks for a proposal. Ordinary edits go straight to revision without a question.

The Worker judges the words in context. The step prompt, recovery prompt and unread note refusal carry the same rule. After a restart, `staff ticket history --previous` shows the earlier conversation. There is no separate approval or server check for agreement. The note check below proves receipt only.

**A proposal counts only when the agent has read the note of the last decision.** The agent program takes a steer at once, but the agent reads it only when its running command ends. So delivery alone proves nothing. A note is read when one of these is true:

- Its message started a turn.
- Its message joined a turn, and a turn completed after that. An interrupted turn does not count.
- The proposal names it: `staff ticket propose --read-note NUMBER`, with the number of the decided proposal.

If not, the server does not file the proposal. The refusal shows the full note and one way out that works: name the note, end the turn, or ask for a Worker restart. A note with files that did not arrive cannot be named yet. A Stop can leave a message without proof that the agent read it. When a later turn completes, the step opens again and brings that note and its files. An errored step waits for a new turn or a restart. The attempt marks a read note, and each unread note travels with the next attempt, for example after a crash. An agent can thus get a note twice. A command stage passes the note of an approval on, so two notes can wait. The last number then names both.

A CLI from before `--read-note` sends no such field. For it, a delivered note counts, because nothing starts the step again if that agent ends its turn.

A send-back without guidance or an approval to Done asks the mover to interrupt the current turn. The stop keeps the turn that ran when the decision was made, so a late stop never ends the next step's turn. Done opens no new step. See [Review](review.md).

One guarded write repeats every readiness check and moves the queued attempt to active, so two passes cannot both win. The loop starts or reuses the conversation and builds its opener from the current Ticket and saved workflow. The idle path uses Queue mode, so it waits if a turn starts before delivery. Recipient custody saves the opener and its decision notes before native preparation starts. It releases the admission lock at that boundary. Acceptance alone does not complete the attempt or prove a turn started. The recipient restores waiting input after a restart and preserves uncertain attempts without automatic replay.

| Delivery fate | What happens to the attempt |
| --- | --- |
| started, queued, or injected, Worker-owned stage | The step counts as started. The attempt stays active. |
| started or injected, Paired opener | The attempt waits, so no second automatic opener is sent. |
| queued, Paired opener | A decision with a note stays active until its receipt. Other queued openers move to waiting. |
| refused because somebody stopped it before the agent got it | The attempt becomes waiting, as after a Stop of its turn. The next message that comes after the Stop brings the opener to the Worker, in the same prompt or before it. |
| refused because the backend did not start, Worker-owned stage | The attempt becomes errored. The failed conversation stays for an explicit restart. |
| any other refusal, or suppressed | The attempt closes and a new queued one opens. It [waits](needs.md#the-mover) before the next try. |
| uncertain | The attempt becomes errored. Regular Staff does not resend a prompt that may have arrived. |
| dropped because its need ended | Nothing. Done or a send back already ended the step. |

An outcome that settles later, for example after a restart, reaches the step owner from the record of the message, in the same write, through the step-opener need that sent it. It changes only the attempt that sent the opener, so a late outcome never touches a newer step.

On a Worker owned stage the agent runner reports each turn in the Ticket's conversation. The conversation record calls it in the write that changes a turn, and it reports through `apply()` against the open attempt. The attempt follows a turn only after its own opener reaches the conversation. Paired stages leave later turns to the conversation. When that turn ends without a proposal, the attempt waits; a later turn, such as a person's message, makes it active again. A turn that fails errors the attempt. When the Worker then starts another turn, for example after a message, the attempt is active again and its error ends. If that turn fails too, it is a new error with its own notice. A message does not clear the error of a step that never reached the Worker, or of a failed command. Only filing a proposal or a decision ends the attempt. A turn of the attempt that compacts the conversation also reports `conversation_compacted`, and the rule set derives a **memory notice** for that compaction, because nothing in the shortened conversation says that the Worker forgot. The mover sends it once, as a steer into the step's running turn. It never wakes an idle Worker: when the turn has ended, the notice goes in the next one. A backlogged Ticket's notice waits until the backlog ends. Regular Staff's own `/compact` after about 50 minutes without activity runs outside any turn of the attempt, so it sends no notice: the Worker was idle, so there is no step to continue. Before a held notice is delivered, `pre_dispatch_validate` checks that its need is still wanted. A step opener keeps its original message; at delivery Regular Staff adds any needed memory note as a separate input, so replay keeps the opener’s identity.

A Worker of a new home finds its skills and its guide [as files in its Ticket folder](starting-files.md), and its messages name the file of the stage. The rest of this section is about a Worker without these files.

The first turn includes the shared skills, the specialist skill and the Ticket’s saved guide. Regular Staff sends matching instructions once. If a specialist rule differs, the Worker sees both versions and follows the saved guide where they conflict. Codex receives the Worker role in its session instructions. Other drivers keep the role in the first message.

Each step opens with the current Brief. If it is too long, the Worker reads it in full through the CLI. Older Tickets without a Brief start with the workflow. After context recovery the Worker reads the Ticket and skills again. Each step tells the Worker to do the work of the stage before it proposes, and not to repeat an external action that is already complete.

## When the stages change

The guide goes to a Worker once, so [a change of the stages ahead](tickets.md#change-the-stages-ahead) needs its own words. The next message that starts a turn brings a short note after it, whoever sent the message. The note shows the line of stages, what is gone, and the text of the new stages. It interrupts nothing and wakes nobody. If only the text of a stage changed, because the User [went back to an older version](worker-types.md#go-back-to-a-version), the note comes when that stage starts. It is one sentence with the new text.

`ticket_conversations.known_stages` holds the stages that the Worker still knows, and is empty when it is up to date. The note is the difference from the stages now. So several changes make one note, and changes that cancel each other make none. A message into a running turn and an agent's own command, such as `/compact`, go without the note. The next turn brings it. A new conversation and a memory-loss note carry the current guide.

## Command stages

A command stage's step is one run of its command, not a prompt. The mover starts it in place of an opener, with the same readiness checks, except that a command needs no model. It does not wait for the Worker's turn. The run goes into the machine's mailbox with a context: the Ticket and stage, the accepted fields, the attempt and its deadline, and the notes of the decisions before it. The context never holds a secret value or a sent-back file. See [Executor](executor.md#command-runs) for the run itself.

```
 mover ──► command run in the mailbox ──► machine code runs it
                                                 │
 apply(command_run_ended) ◄── result, by attempt ┘
   pass ──► apply(propose): checks, then the ceiling
   fail ──► the stages that the stage sets for a fail, then the command again
            without them, or after two repairs: errored attempt, one notice to
            the supervisor, and one to a Worker that asked for this run
   broken ──► errored attempt, as above
   interrupted, safe to rerun ──► the recovery rule below
```

The home's one receiver judges each result. Exit 0 is a pass: the output becomes the stage's proposal through the same checks and ceiling as a Worker's, with a link to its run record. A nonzero exit, a timeout, or output that a check refuses is a fail. [What happens then](#after-a-fail) is a setting of the stage. A folder that could not be prepared, or a run that was stopped or cut off, is broken: a repair of the work cannot help. A broken run, or a fail without that setting, errors the attempt, shows its reason on the Ticket, and tells the supervisor once. The reason holds the last lines of the command's log, or of its output when the log is empty, and the path of that file. An interrupted command that is safe to rerun goes through the recovery rule below. Any other interruption stops the stage, so a command that sends or deploys never acts twice by accident. A run with proof that it never started is due again. When the stage asks for a [proposal in parts](tickets.md), the output must fill the parts, so an output that is empty or too large to carry is a fail there. Each run prints the whole proposal, so an optional part that it leaves out is gone. The Worker or a supervisor can also file the stage's proposal, and the card shows who did.

**A command can wait for the User.** If an agent that asks first wrote it, the step stays queued until the User allows the command. See [the modes of an agent program](conversations.md#the-modes-of-an-agent-program).

**A rerun is explicit.** Rerun on the web page and `staff ticket rerun` run the command again. The supervisor can ask for it. So can the Ticket's own Worker, but only at a command stage: it cannot restart itself or act on another Ticket. Whoever asked hears of the fail, so a rerun that the Worker asked for also tells the Worker. Apart from the repair below, no other fail wakes the Worker.

<a id="after-a-fail"></a>**After a fail.** A command stage can set `after_fail`: `repair`, or a list of stages that its author wrote. After a fail, those stages come after the failed one, and then a new round of the command, such as Tests, Repair, Tests 2. The failed stage stays with how the command ended, and its approval has the method `failed`. The first added stage is a normal step, and its opener holds that text. The Reviewer of the command moves to the new round. An added stage has no Reviewer unless its author names one. The third fail of a command stops the Ticket, as a fail without the setting does. That number is fixed. An added stage can be a command too, but it cannot have its own `after_fail`. An unread note goes to the first added stage.

**One rule stops a run.** Each run has a row that stays unfinished until its machine reports the end. The mover stops an unfinished run whose attempt is no longer active, whatever ended the attempt: a send back, a rerun, a move, a delete or a proposal that someone filed. No step starts in that folder, and no cleanup clears it, until the run ends. A move waits for that end before it checks the folder, as it does for a Worker.

A send back at a command stage takes text only: the server refuses files, and the web hides file controls on the note box. A valid send back runs the command again with the note in its context. The pass that becomes the proposal is the receipt for that note, so a failed or stopped run leaves the note for the next one. A note on an approval is for the next Worker too, so it goes on to the next opener. That opener also names the command stage and its run record, because a row is not the Worker's context.

## Where it shows up

The working mark comes from the conversation's one activity value, not the attempt. See [Conversations](conversations.md#what-comes-back-out). A waiting attempt on a Worker owned stage still shows as Worker owned while the Ticket waits for a proposal. A Worker can have good reasons to stop, so Regular Staff does not prompt or error it. An errored attempt shows as one red line on the Ticket page, in plain words: who decided what and that it did not reach the Worker, never the stored reason. A cause that a person can cure, such as a missing Git, takes the line and names the machine and the cure. The line opens into a card with Cancel and Restart and retry. On a command stage, the web card shows how the command ended, and its button is Rerun. The iPhone still shows the words of a Worker there. The card warns that the Worker may receive a message twice only when the message may already have arrived. In the conversation, a step opener that did not arrive keeps its decision rows, with a "Not delivered" line and Try again, which is the same restart. The errored attempt also sends one notice to the Ticket's assigned supervisor: the Chief for a Chief ticket, its Manager otherwise. The notice names the reason, for example "could not start (backend_did_not_start)", "delivery uncertain" or a failed turn's summary. A known cause is named too, as in "could not start (output_line_limit): …". Any other text of the agent stays in the conversation and out of the reason. Beside "delivery uncertain" the cause stays a separate detail, because the iPhone matches that reason exactly. A sender whose message is refused sees the reason too, as in `message refused: backend_did_not_start`. A new turn of the Worker or a restart ends the error. The loop never does it by itself. A restart proves that the old Worker stopped, then reports it through `apply()`: the old attempt closes whatever its state, and a fresh one queues. Only the mover starts it, so the restart's reply says the step is queued, or names what holds it. A turn that someone asked to stop leaves the attempt waiting.

**Recovery.** One rule in the core handles cut-off work. When the runner reports an interruption, the attempt closes and a resume attempt queues for the same stage. The resume opener carries its unread decision notes. It tells the Worker why the turn ended and asks it to inspect the work before it repeats an external action. A deploy, a home crash, a lost process and an executor restart all reach this rule.

An ordinary message with a captured interruption notice can resume the same attempt if it reaches the Worker first. Regular Staff confirms delivery before it retires the queued opener. If the opener still carries unread decision notes, it keeps its place. A stage or Worker change prevents the old delivery from taking up a newer attempt. If delivery is refused or uncertain, the Ticket shows the reason and the supervisor hears of it once.

A fresh opener and a compaction notice tell the Worker where to read the last decision. It stays readable after a conversation change, and a read note does not travel again.

A blocked or backlogged Ticket keeps its queued resume until the pause ends. A Ticket at Done or with a parked proposal has no open attempt. A stop by the archive of its Manager also waits, and it does not count. After two resumes in a row, another interruption errors the attempt and alerts its supervisor once. A new stage, a send back or a restart resets the count. If a machine is away, its turns stay open until it returns and reports them.

Database work runs on the server's main thread, so it delays every request until it ends. Related start facts share a transaction when no file or process operation separates them. Custody, dispatch, and acceptance retain their separate recovery boundaries. Restart preserves ownership if the old Worker cannot stop. After a proven stop, a configuration failure clears the old link and leaves an errored attempt until explicit restart. Automatic work cannot resume with the old settings.

## Code

- `server/runtime/worker_step_readiness.ts`: the readiness decision.
- `server/runtime/worker_step_start.ts`: one step's start.
- `server/runtime/command_step_start.ts`: a command stage's start, and the receiver of its result.
- `server/command_runs/`: the run's row, its result, and the machine's side.
- `server/tickets/data/command_results.ts`: what a run's result does to its attempt.
- `server/needs/mover.ts`: the mover, which starts each ready step and stops turns.
- `server/runtime/worker_memory.ts`: the memory-loss note's text and message id.
- `server/runtime/logic/stage_change_note.ts`: the note about changed stages.
- `server/tickets/data/step_attempts.ts`: the step owner, the only writer of Step Attempts.
- `server/runtime/conversation_start.ts`: starting the conversation and sending.
