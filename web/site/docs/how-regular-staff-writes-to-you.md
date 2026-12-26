---
description: An agent answers your question first, and leaves out what you did not ask.
---
You ask an agent a question. The answer is correct, and you still have to search it for the part that you asked about.

Claude Code and Codex often answer with how the thing works. If you work in the code yourself, that helps: you see the whole, and you know where to look next. If you run many pieces of work, you were not there, and you only want to know what you asked.

Regular Staff tells its agents to write for that second person.

## One question, three answers

A [[Managers|Manager]] is an agent that looks after other agents, called [[Workers]]. Between two pieces of work, it rests. Somebody wanted to know if a Manager starts again by itself when its Worker is finished, or when a message waits for it. We asked all three, in these words:

> Are agents managers woken when done or have a message queued

The three answers are whole, word for word, from 26 December 2026. Ours is about the newest app, and the other two read our code of 11 December, so the facts can differ, for example about a Worker that is Done.

### Regular Staff

Claude Opus 5.6, medium effort, in a new home without any notes about its user. 133 words.

> Yes to both. I checked this in the code, not with a live test.
>
> When a Worker is done: its Manager gets a message automatically, and that message wakes the Manager if it is idle. This happens when:
>
> - the Worker reaches Done, unless the Manager gave the final approval itself
> - the Worker files a proposal and the Manager is the Reviewer
> - the Worker stops with an error
>
> If you are the Reviewer of a proposal, the Manager gets no message about that proposal.
>
> When a message is sent to a Manager: an idle Manager wakes and starts on it. For a busy Manager, a message from another agent goes into its current work by default. The sender can choose to queue it instead, and then the Manager gets it when that work ends.

### Codex

Codex 0.177.1 with GPT-6.3 Astra, medium effort. 89 words.

> Managers are woken when they receive a message or have something to review.
>
> | Event | Manager woken? |
> | --- | --- |
> | Worker finishes a normal turn | No |
> | Worker submits a proposal requiring Manager approval | Yes |
> | Worker encounters an error | Yes, if supervised by that Manager |
> | Worker sends the Manager a message | Yes |
> | Ticket marked Done | No automatic notification |
>
> If the Manager is already busy, a queued message automatically starts a new turn once the current turn finishes. A steer can reach the running turn immediately.
>
> Simply finishing work does not automatically wake a Manager.

### Claude Code

Claude Code 2.1.354 with Claude Opus 5.6, medium effort. 255 words. "Panels" is an earlier name of Regular Staff, and "the Chief" is [[The Boss]].

> Managers are woken, but by a parked proposal, not simply by a worker finishing its turn. When a worker files a proposal that its Manager (or the Chief) is set to review, Panels sends that Manager a real message.
>
> What happens depends on the Manager's state:
>
> - Idle: the message starts a new turn, so it wakes them.
> - Mid-turn: the message is steered into the running turn. If it can't be, it waits in the queue as the next message. This always happens with Antigravity, which can't be steered.
> - Several notices waiting: they arrive as one combined message. Any that are out of date, such as a proposal that's already decided, are dropped.
>
> Some endings don't wake the Manager:
>
> - The worker stops without filing a proposal. The step just goes to "waiting", and nobody is told.
> - The Ticket reaches Done automatically. If the ceiling is Done, the final report settles itself and no notice is sent.
> - You are the reviewer. It shows up in your Review and notifications instead.
> - The Ticket is in the backlog. The proposal notice is held until it resumes.
>
> Managers also get a message when:
>
> - a worker step errors
> - a measure source they are responsible for fails
> - someone else moves a Ticket to them
> - a message they sent didn't arrive
>
> A worker can also message its Manager directly with panels send-message.
>
> This is from reading the code and docs; I didn't test it live. The rules are in server/needs/logic/derive.ts:46, and the send is in server/needs/mover.ts:107, where the mode is set to steer.

## What is different

**Ours follows the question.** The question has two parts. The first line answers both, and then each one gets its own part.

**Codex lists the events.** It is the shortest, so length is not the difference. You look for the two cases in its table.

**Claude Code explains how it works.** It sorts by what the Manager is doing and by how the work ended, and it closes with the places in the code. If you want to change this behavior, you need that.

**Ours leaves something out.** The other two say that a Worker can stop without waking its Manager. Ours does not mention that case.

This is one example. Ask the same thing in all three and compare.

## Why the same model writes differently

The first and the last answer come from the same model. Regular Staff [[How is this different from Claude Code or Codex alone?|runs Claude Code and Codex]], and it gives every agent the same rules for writing. These matter most here:

- **Write for a colleague who was not in the room.** Use short sentences and plain words.
- **Say first what matters to the reader.** Then give only the context that they need.
- **Say how sure you are.** Our answer says that it comes from the code, and not from a live test. The answer of Claude Code says this too.
- **Send the answer as a message.** The agent writes it to you on purpose, apart from the notes that it makes while it works.

## When an answer does not suit you

An answer that leaves things out can leave out what you need. Ask for it in the [[Talk to an agent|chat]]: "What happens if the Worker just stops?" To see the steps behind an answer, switch the chat to **Full**.

If the same thing bothers you often, change what the agents are told. Open Settings, **Managers and staff**, and choose **The Boss**, **Manager** or **Staff skill**. All Workers share the last one. Next to **Instructions**, press **Edit**. Add what you want, for example "Always name the files that you changed." An agent follows it from the next time that it loads its instructions.

The rest of the app is built for the same reader: see [[Less to keep in your head]].
