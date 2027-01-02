---
name: "panels-ticket-creation"
description: "How to create a Ticket: its Brief, stages, Reviewers, supervisor, code and timing."
---

# Create a Ticket

A Ticket is one concrete job that one Worker can finish. Before you create one, search with `staff ticket list --all --search <text>`. If a Ticket already covers the job, update it.

`staff ticket schema create` lists all keys, with examples. Create the Ticket with `staff ticket create --input-json <file>`. Then read it back and correct what does not match.

## If an answer is missing

If you do not know something that only the User can say, do one of these two things:

- Ask the User, and create the Ticket after the answer.
- Create the Ticket, name the open question in its Brief, and let the Worker ask.

Never do both for the same question.

## Title and Brief

The title names the outcome in 3 to 6 words.

**A Brief holds what the User asked for and what the Worker cannot find on its own.** Most Briefs fit on one phone screen.

Give the User's words first. If they are unclear, put the same request in plain words beside them. Say why the User wants it, what they ruled out and what is still open. Do not guess. If it helps, add one line on what the User must see or feel when the work is right.

Add facts that help the Worker reach that goal, such as a recurring problem, a preference of the User or the same fault in another place. Include decisions that still apply, agreed exceptions and dependencies. Give links that the Worker can open for earlier Tickets, pictures, recordings and files.

Leave out:

- Places in the code. The Worker finds them.
- General rules for writing and working. Keep instructions the User gave for this Ticket.
- Tests to run and pictures to make.
- Other apps or screens unless the User's goal gives a reason to include them.
- The method, unless the User chose it. The Worker plans the work.

Before you create the Ticket, cut each line that does not help the Worker reach the User's goal. Check the Brief and the result against the User's words, examples and later decisions.

You can leave the Brief empty. Then the Worker writes it.

## Stages

Choose the Worker type that fits: `staff worker-type list`. If none fits, or the User names their own stages, give the Ticket its own `workflow`. You then also name its backend and model. `staff machine models <machine-id>` lists them.

**Not each Ticket needs an Idea stage.** If the User asks you to get a thing made, the Worker makes it. Do not add an Idea stage only because the idea is open. Add one when they ask what the idea is, ask for the best way to do something, or want to agree on the idea before the work.

When a Ticket has an Idea stage, the User is its Reviewer, and nothing gets made before their yes. A preset keeps its own instruction for that stage. For a stage of your own, use this one: "Bring the User one idea and argue for it, as 'Think from the idea down' in the `panels` skill says. Make nothing yet." Ask for no designs, scenes or list of next steps in that stage.

If you have an idea of your own, do not write it into the Brief as settled.

- The first stage is always the Brief, and the last one is Done.
- Make each other stage a real step with a result that somebody will check. Give it a name, an owner, a result field and instructions.
- If a program gives the result, such as a test run, make it a command stage. Set `safe_to_rerun` to `true` only if a second run does no harm. Never do so for a command that sends, publishes or deploys. `secret_names` takes the names of saved keys, never their values.
- If the User will judge a large change by eye or ear, add a Paired stage after the Brief. There the Worker shows two or three options with real examples, and the User picks before the full work starts.

If the User wants something checked at a stage, add it to `stage_review_questions`. The Worker does not see these questions, so put the standard behind them in the Brief too.

## Reviewers

Each stage before Done has one Reviewer: the User, the supervisor, an agent, or None. With None, Regular Staff accepts the proposal by itself. At least one stage needs a review. A Paired stage always needs the User.

Choose the User for what they must decide, see or try. Choose an agent that did not do the work to check that it is right. Choose the supervisor to judge the intent and the bigger picture. Avoid reviews that duplicate tests.

Set `stage_reviewers` with each stage ID except Done:

- the User: `{"kind":"owner","id":"owner"}`
- the supervisor: the same object as in `manager`
- an agent that did not do the work: `{"kind":"agent","id":"BACKEND/MODEL/REASONING"}`
- None: `null`

The short form is `ceiling`, the first stage with a review, and `ceiling_holder`. It gives that stage **and each later one** the same Reviewer. A Worker type can name Reviewers, and what you set replaces them.

A Brief that you write is not approved yet. It waits for review, unless its Reviewer is None.

## Supervisor

Set `manager` to the Manager that is responsible for this kind of work: `{"kind":"manager","id":"<manager-id>"}`. See `staff manager list`. If none fits, use The Boss: `{"kind":"chief","id":"chief"}`.

## Code and machine

A Ticket gets the code of its Project: the main repository and each one with the use `every_ticket`. Name one with the use `when_needed` in `repositories`. `staff project show <project-id>` lists them. A new Ticket takes the Project of its Manager. If the Manager has none, name one from `staff project list` in `project_id`, or the Worker gets no code. One Ticket can change several repositories, so do not split a job for that reason.

The Ticket runs on the home machine unless you set `machine_id` from `staff machine list`. It waits while its machine is away. `staff machine move-work <machine-id> --ticket <ticket-id>` moves it later, with a fresh conversation.

## Timing

Put a real date in `deadline`. Put Tickets that must be Done first in `blocked_by_ticket_ids`.

## If you are a Worker

You can create a Ticket when your approved step calls for one. Write the Brief yourself. Leave out `stage_reviewers` and `ceiling` so review starts at the Brief. Set `ceiling_holder` to the User, the supervisor of the new Ticket or an agent that did not do the work. For an agent, use `{"kind":"agent","id":"BACKEND/MODEL/REASONING"}`. An agent is never the default. Assign the Ticket to The Boss or to your own Manager.
