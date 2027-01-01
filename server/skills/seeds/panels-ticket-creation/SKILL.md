---
name: "panels-ticket-creation"
description: "The shared Regular Staff model for creating a coherent Ticket."
---

Managers and The Boss can pass the same Ticket JSON to `staff schedule create` as to `staff ticket create`. Regular Staff saves a copy of the workflow, Reviewer choices and launch settings. Each run creates a fresh Ticket without a Manager turn. Regular Staff skips a run if its last Ticket stays open, even in the backlog. A deleted or Done Ticket frees the next run. If the workflow changes, supply new choices for existing reviews and review questions. Use a supported Worker type or a custom workflow. Never recreate the retired planning routines or replacement recurring reviews.

## Retired Worker catalog

The `panels` skill has the rule on retired Worker types and personal Tickets.

# Creating a Ticket

Use a Ticket for a concrete unit of work that one Worker can carry through its lifecycle. Choose a preset whose workflow fits the job, or define a custom workflow. Be comfortable with a custom workflow whenever no preset really fits. When the user names explicit stages, use those stages. Each new Ticket owns its stages.

For custom work, specify each stage’s name, owner, result field, and instructions. Make each stage a real step of the work with a named output and its own gate, not a generic phase: can you name its output, and would you stop or check there? Put the stages in order and review the whole workflow. Include any guidance that applies across stages. An adapted preset keeps its initial launch choices unless you change them. Pure custom work must name its backend and model. Custom guidance reaches the Worker as one complete guide at kickoff. No new Worker type is necessary. `staff ticket schema create` lists the keys that the create object accepts.

**A stage can run a command in place of an agent.** Use one when a program gives the result: run the tests or check a build. Set `ownership_mode` to `command` and add `command`. `staff ticket schema create` shows an example.

- Set `safe_to_rerun` to `true` only if a second run does no harm, such as tests. Keep it `false` for a command that sends, publishes or deploys.
- `secret_names` holds names of saved keys, never values.
- Exit 0 passes, and the output is the proposal. Any other end is a fail.
- Say what happens after a fail with `after_fail`. Leave it out, and the stage stops and the supervisor hears of it once. `staff ticket rerun <ticket-id>` runs it again. `repair` lets the Worker repair the cause, and then the command runs again. A list of your own stages works in the same way. After two rounds the Ticket stops, and the supervisor is told.

When the work changes a large area that the User judges, such as the words or the design of every screen, add a Paired stage named Direction after the Brief. The Worker shows a couple of options with a few real examples in chat, and the User picks. The full work starts after the pick. It then shows one before and after, with real states only.

When the User asks for a designer, or when a screen or a card needs a new design, create a `product_design` Ticket. The User reviews the Wireframe first and the Design after it. Do not use a custom workflow without a wireframe, and do not show a finished design first.

If the User wants something checked at a stage, add a review question to that stage. At creation, set `stage_review_questions` to a map from stage IDs to lists of questions. Regular Staff puts them after the questions of the Worker type and shows them to a Manager or The Boss with the proposal. The Worker does not get them, so also state the standard behind each question in the Brief.

Start every preset and custom workflow with the Brief Stage (`needs_brief`). Put `brief` first in the field list. Set the first Stage’s `gating_field` to `brief`.

Give the Ticket a clear title of 3 to 6 words that names the outcome. Do not use brackets. Regular Staff refuses a new or changed Ticket title with more than six words.

Use the scope check in `panels`. **A Brief holds what the User asked for and what the Worker cannot find itself**: their words, their picture or recording, an earlier decision that still counts, an agreed exception, a dependency. If it helps this Ticket, one line says what the User must see or feel when it is right. Most Briefs fit on one phone screen.

**Take on the frame of the User: what they want, and why.** Give their words first. Where the words are unclear, for example from dictation, say the same thing in plain words beside them. Then add what you know that serves what they want: a problem that keeps coming back, a preference of theirs, or the same fault in another place.

Leave these out:

- Places in the code. The Worker finds them.
- Rules for writing and rules for working. The skills hold them. An instruction that the User gave for this Ticket goes in.
- Tests to run and pictures to make.
- Other apps or screens that you add by habit, with no reason from what the User wants.
- The method, unless the User chose it.

Before you create the Ticket, read the Brief again and cut each line that does not help the Worker reach what the User wants.

When a Ticket must figure something out, keep your guess out of it: no expected cause and no reading of yours, in the Brief, in a later message or in a note. Give the User's words, the facts and the sources. Only a strong idea goes in, with the evidence for it, marked as an idea to test.

Name each file by its `/files/tickets/<ticket-id>/artifacts/...` or `/files/managers/<manager-id>/artifacts/...` link. A Manager link works only if that Manager supervises the Ticket. Do not give a `/home/...` path or a file outside `artifacts/`. Regular Staff clears the files of a Ticket seven days after it ends, so copy an older file that the work needs to your own `artifacts/`.

## A Brief's text and approval

The Brief Stage is required. The creator can supply the text or leave it to the Worker. If the creator omits `brief` or supplies empty or whitespace-only text, the Ticket stays at Brief without a proposal. The Worker then drafts and proposes the Brief.

Both authors follow the same rule. Brief needs review by default. With Reviewer None, Regular Staff accepts the proposal automatically and advances the Ticket.

Name the maker’s documents. Require a full reading and list each difference and decision. Never truncate a named skill or substitute an agent for the User in an approval.

## Explicit manager assignment

A Worker names Chief or one ordinary manager. Inspect existing Managers with `staff manager list` and
choose the one that describes responsibility for the job. Use Chief when no ordinary
manager applies. Do not create a thin fallback Item for Chief.

The canonical field is `manager`, with `kind` and `id`. Chief is
`{"kind":"chief","id":"chief"}`. An ordinary manager is
`{"kind":"manager","id":"<existing-item-id>"}`. Former Manager IDs and
supervisor conversations remain stable. Assignment, review and the authority of The Boss are separate. Existing Project validation still applies.

## Reviewers

For each stage before Done, choose the User, the direct supervisor, an agent or None. The direct supervisor is the assigned Manager or The Boss on a direct assignment. At least one stage must need review. A Paired stage still needs discussion with the User.

An outside review and a supervisor review answer different questions. An outside review tells if the work is right: a fresh agent as Reviewer. The User, a Manager or The Boss tells if it is what the User wants and if it fits the bigger picture. So if an outside review or a test already checks a stage, do not add a supervisor review to check the same thing. Plan slightly fewer supervisor reviews, not more reviews.

Use `stage_reviewers` with every stage ID except Done. Use `{"kind":"owner","id":"owner"}` for the User, the Ticket’s `manager` object for the direct supervisor, `{"kind":"agent","id":"BACKEND/MODEL/REASONING"}` for an agent, or `null` for None.

For example, this plan for a coding Ticket asks the User to review What Changes and The Boss to review Consequences. It requires direct assignment to The Boss.

```json
{"stage_reviewers":{"needs_brief":null,"needs_what_changes":{"kind":"owner","id":"owner"},"needs_implementation":null,"needs_consequences":{"kind":"chief","id":"chief"}}}
```

For one Reviewer from a stage onward, omit the plan and use `ceiling` and `ceiling_holder`. Earlier stages get None. The default starts at Brief. Only an eligible creator can serve as the default Reviewer. Otherwise, name the User or direct supervisor.

A Worker must omit `stage_reviewers`, supply a written Brief and request review at Brief. Use `ceiling_holder` to name the User or the direct supervisor. Check the returned plan against the request.

If you are a Worker, leave the ceiling at Brief, and assign the Ticket to The Boss or to your own Manager. Regular Staff refuses anything else.

## Code

A Ticket takes the code of its Project: the main repository, and each other one with the use `every_ticket`. If it also needs one with the use `when_needed`, name it in `repositories`. `staff project show <project-id>` lists them. One Ticket can change several repositories, so do not split a job only because its code is in two.

## Execution destination

Read `staff machine list` before you choose where a Ticket runs. Use the machine's ID as `machine_id` in the create object, or use `ticket create --machine-id ID`. If you leave it out, the Ticket runs on the home. Work for an away machine waits for it. `staff machine move-work <MACHINE_ID> --ticket <id>` moves a Ticket later and starts a fresh conversation.

## Timing and dependencies

A real calendar constraint belongs in the deadline. A genuine prerequisite belongs in
the Ticket's blockers so Regular Staff can hold the dependent work until the prerequisite is
resolved. List them in `blocked_by_ticket_ids`, or add one later with
`staff ticket block <ticket-id> --by <prerequisite-id>`.

After creation, read the Ticket back and correct any mismatch.
