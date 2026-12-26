---
description: An agent first answers you and says what it recommends. How it got there comes later.
---
You were not there when the work was done. So an agent in Regular Staff first answers you and says what it recommends. How it got there comes later.

## One question, three answers

> Hey, can you find how I would be able to build an Android app for panels, but I don't have an Android phone. […]

"Panels" is our earlier name. We cut each answer after the sentence that passes 60 words.

### Regular Staff

> Yes, you can build and test an Android app without an Android phone. Only a Google Play release is likely to need one, briefly.
>
> What I recommend: make a small Android app around the web screens that Panels already has. They already work on phones, so this is much less work than a second app from zero. The app must let each person enter the address of their own home. […]

### Codex

> Yes, we can build and test a Panels Android app without owning an Android phone. We can do it entirely on Linux or a Mac.
>
> How we'd do it
>
> | Option | What it gives us |
> | --- | --- |
> | Android Emulator | A virtual Android phone on Linux or Mac. We can install the app, interact with it, take screenshots and automate tests. |
> | Android Device Streaming | Remote access to real physical Android phones, including Pixels and Samsung devices, through Google. |
>
> […]

### Claude Code

> Yes, you can build an Android app without owning an Android phone. Write and build it on Linux, then run it in Google's Android emulator (a virtual phone), ideally on an Apple Silicon Mac if you have one. Most of the app already exists, because the Panels web app works at phone size.
>
> What I checked
>
> I ran Panels in Chromium set up as a Pixel 7:
>
> - Screens: Workspace, Chief, Review, a Ticket and Settings all loaded with no page errors or sideways scrolling. […]

## What to look at

- **After the yes,** ours says what to build, and why. Codex lists the tools. Claude Code says how, and then what it tested.
- **Length is not the difference.** In full, ours has 375 words, Codex 389 and Claude Code 533.
- **Ours leaves something out.** Claude Code later warns that a virtual phone is bad at showing battery limits.

## Why, and how to change it

Regular Staff [[How is this different from Claude Code or Codex alone?|runs Claude Code and Codex]], and gives every agent the same extra rules: write for a person who was not in the room, and say first what matters to them.

If you miss something, [[Talk to an agent|ask in the chat]]. To change how agents write, open Settings, **Managers and staff**, and edit their **Instructions**.

*Answers of 26 December 2026, medium effort: Regular Staff with Claude Opus 5.6 in a new home, Codex 0.177.1 with GPT-6.3 Astra, Claude Code 2.1.354 with Claude Opus 5.6. We do not promise an Android app.*
