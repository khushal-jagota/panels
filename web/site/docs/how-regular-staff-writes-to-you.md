---
description: You were not there when the work was done, so an answer starts with what it means for you.
---
You gave an agent some work and did something else. Now you come back, and the answer talks about files that you never opened.

Claude Code and Codex often answer with the files and rules that they read. If you work in the code yourself, that helps: you know where to go next. If you run many pieces of work, you were not in the code. You must first work out what the answer means for you.

In Regular Staff, an agent is told to do that step for you.

## One question, three answers

We build an iPhone app, and its code has its own test run. We asked this about it:

> Why do we require an iOS run every time for something as simple as changing how something looks?

[TO CHECK: the project code that our agent had] Codex and Claude Code had our project code of 19 December. **[…]** marks a place where we cut something.

### Regular Staff

[TO FILL: Claude Opus 5.6, medium effort, and the date, when confirmed]

> [TO FILL: the answer from the fresh home, word for word]

### Codex

Codex 0.177.1 with GPT-6.3 Astra, medium effort, 26 December 2026.

> We don't need a full iOS run for every visual change. Our rules distinguish three things.
>
> - Visual review — PRINCIPLES.md calls for a one-off Simulator review to verify appearance and polish.
> - Pre-PR tests — AGENTS.md requires both Swift host test suites for all iPhone work, even cosmetic changes. Neither requires a simulator.
> - Native CI — runs only when iOS changes reach main, or when manually triggered.
>
> The second requirement is broader than necessary, in my view. Changing a colour or spacing doesn't justify rerunning offline persistence and networking tests.
>
> I'd recommend making verification proportional to the change. For purely cosmetic work, review the finished appearance once. Run behavioral tests when the affected behavior warrants them.
>
> We already have a principle supporting this in AGENTS.md — a check follows a piece of work, not a file and not an edit.

### Claude Code

Claude Code 2.1.354 with Claude Opus 5.6, medium effort, 26 December 2026. The whole answer has 353 words. We show its start and its advice.

> We mostly don't. The closest thing to an every-time rule is one broad line in CLAUDE.md, and I think it's too broad for visual changes.
>
> What triggers iOS checks
>
> - Pull requests into staging: no iOS run. The three required checks are the type check, server suite and web suite.
> - Merges to main: .github/workflows/ios.yml runs the two host test suites and an unsigned Simulator build, but only if something in ios/\*\* or the workflow file changed. It has no exception for appearance-only changes.
>
> […]
>
> For a visual-only iPhone change, a compile and a quick Simulator look or screenshot make sense. The compile catches broken Swift, and the screenshot shows whether it looks right. […]
>
> Want me to make that edit? […]

## What is different

Codex and Claude Code say which rule asks for the run, and in which file it stands. With that, you can go and change the rule.

[TO CHECK against the new answer] Ours says when the run is needed, what can go wrong without it, and how long it takes. With that, you can decide if the run is worth it, and you do not have to open a file.

[TO CHECK against the new answer] Ours also misses something. The other two say that the rule is too broad, and ours does not. To get that, you must ask.

## Why the same model writes differently

Regular Staff [[How is this different from Claude Code or Codex alone?|runs Claude Code and Codex]], so the model can be the same. The difference comes from the rules that we give to every agent:

- **Write for a person who was not in the room.** Say what the thing is and why it matters before anything else, in plain words.
- **Leave out what only adds detail.** The reader can ask for more.
- **Say how sure you are.** A guess is called a guess.
- **Send the answer as a message.** The agent writes it to you on purpose, apart from the notes that it makes while it works.

## When an answer does not suit you

A rule does not make every answer good. If one leaves out what you need, or is not clear, say so in the [[Talk to an agent|chat]]: "Which file is that?" or "Say it in simpler words." To see the steps behind an answer, switch the chat to **Full**.

If it happens often, change what the agents are told. Open Settings, **Managers and Workers**, and choose **The Boss**, **Manager** or **Worker skill**. Next to **Instructions**, press **Edit**. Write what you want, for example "Always name the files that you changed." An agent follows the new text from the next time that it loads its instructions.

The rest of the app follows the same idea: see [[Less to keep in your head]].
