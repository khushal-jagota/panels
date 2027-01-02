---
description: A Worker can use the computers of Anthropic or OpenAI, with the plan that you have.
---
A [[Workers|Worker]] can do its job on the computers of Anthropic or OpenAI, with the Claude or ChatGPT plan that you have. You rent nothing, and your own computer stays free for you.

For example, you tell [[The Boss]]: "Make the signup page load faster. Run this task in Codex Cloud." The work comes back to you in the same way as all other work, with the same [[Stages|stages]] and the same [[Reviewers]].

## Start a task there

Say "in Claude's cloud" or "in Codex Cloud" when you give out the work. You can also choose **Claude's cloud** or **Codex Cloud** in the list of agents, for one type of Worker. [[AI accounts]] shows where. Both are only for Workers, and not for The Boss or [[Managers]].

## What you need

Your code is on GitHub, and GitHub is connected in Regular Staff. [[Projects and code]] shows how. For a task without code, Codex Cloud needs no project on GitHub. Then, for the one that you use:

| | Claude's cloud | Codex Cloud |
| --- | --- | --- |
| Your plan | Claude | ChatGPT |
| On the computer that runs the task | Claude Code 2.1.354 or newer, signed in | Codex 0.180.0 or newer, signed in with ChatGPT |
| Access to your code | Connect GitHub to Claude, on claude.ai/code | Install the [ChatGPT Codex Connector](https://github.com/apps/chatgpt-codex-connector/installations/select_target) on GitHub, for your account and your projects |

If you have several ChatGPT accounts in Regular Staff, Codex Cloud uses the first one.

## The first time with Claude

A task for Claude's cloud starts at once. At the first one, Regular Staff makes two things for you:

- **In your Claude account, a scheduled task** for each project and model. It is switched off and never starts by itself. Regular Staff uses it to start the Worker.
- **On your GitHub account, the private project `regular-staff-answers`.** The answers of your Workers come back through it. Keep it private, because Regular Staff sends nothing while it is public. If you let Claude see only some of your projects, add this one too.

## What a Worker can do there

- **It pushes its code by itself.** A Worker in Claude's cloud or Codex Cloud can push to GitHub without a question, also if you set GitHub to **Ask before changes** in [[Connections]].
- **It merges when you allow it.** It can bring its finished change into your code, also into the main branch. **Merge a pull request** in [[Connections]] decides that, as for every other Worker: it goes ahead, asks you first, or is off.
- **It can open files and send them back.** For example, give the Worker a design and ask for pictures of the screen it builds. It can show pictures, pages and movies in proposals and attach files to messages.
- **Cloud Workers can read each other’s files and Claude’s answers.** Both clouds transfer files through the private GitHub project `regular-staff-answers`. Regular Staff creates it if needed. If ChatGPT or Claude can see only some projects, give it access to this one too.

## How it feels different

- **You see the answer, and not each step.** The chat shows what the Worker says at the end of its turn, and what it asks Regular Staff to do.
- **Your message waits for the end of the turn.** The Worker reads it then.
- **Stop works a little differently with Claude.** Regular Staff does nothing more that this turn asks for. Claude goes on to the end of its turn, and can still push its code in that time.
- **The model stays the same.** To change it, restart the Worker.

If you close your laptop, the Worker goes on with its turn. What it asks for and the next turn wait until your laptop is open again. For work all night, put your whole staff in the cloud: [[Does my computer have to stay on?]]

## Or a computer of its own

A [[Cloud computers|cloud computer]] is a whole computer for one task or Manager. You pay for it at Fly.io, it runs other agents too, and it works with all kinds of files. Claude's cloud and Codex Cloud need only your plan.
