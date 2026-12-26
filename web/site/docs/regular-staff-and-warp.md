---
description: Warp is for working with your agents, or for a team that builds its own process. Regular Staff is a staff that runs the jobs for you.
---
[Warp](https://www.warp.dev/) is two things: a terminal that you work in, and Warp Factories, a cloud service where agents work through the tasks of a team. This page compares the terminal first, and Factories further down.

In short: in the Warp terminal, you work beside your agents. In Regular Staff, a Manager runs them for you: it hands out the jobs, checks them and learns how you like things, and you decide at the steps that you chose.

## In the Warp terminal, you stay with the agent

You can run agents such as Claude Code and Codex [in Warp](https://docs.warp.dev/agents/cli-agents/overview/), each in its own tab. Say you have an app for your expenses, and you want a button that downloads them as a file:

1. You open a tab, start the agent and ask for the button.
2. If you want a plan first, you ask for one.
3. The agent works. Warp [can tell you](https://docs.warp.dev/agents/capabilities/agent-notifications/) when it finishes or needs you.
4. You read what changed, and you can comment on the lines.
5. You say what comes next: repair this, commit it, open a pull request.

Warp shows you which agent needs you. With ten agents, you still say what each one does next.

## In Regular Staff, you give a job

You add the [[Packages|Coding package]], which gives you a [[Managers|Manager]]: an agent that looks after your app. You write to it:

> Add a button that downloads my expenses as a file. Show me the plan, and show me the finished change before you merge it.

1. The Manager starts a [[Workers|Worker]] that has this one job.
2. The Worker reads your code and brings you a plan. The file will hold all your expenses. That is a fair guess, but you want the month that is on the screen. You send the plan back with that note, before anything is built.
3. The new plan takes the month on the screen. You approve it.
4. The Worker builds the button, checks it and shows you the finished change. You send it back with one note: "Put the total in the last line."
5. It adds the total. You approve, and the change goes into your code.

The steps were there from the start. For each one, you choose who says yes: you, a Manager that can send the work back, or none, and then the work goes on. So with ten jobs, the Manager answers the steps that you gave to it, and the ones that you kept wait in one list, [[Review]]. **More agents. Less to watch.**

The work does not have to be code. A Manager can also collect your receipts from your mail each month, or plan your next event. It writes down what you tell it, so you say a thing one time.

## Where Warp is better

- **The terminal and the code.** It is a fine modern terminal with your files and changes beside the agent, and it is [open source](https://www.warp.dev/open-source/warp-terminal).
- **More computers.** It [runs on](https://docs.warp.dev/getting-started/quickstart/installation-and-setup/) Mac, Linux and Windows. Regular Staff installs on a Mac with Apple silicon or a Linux server, and from Windows you [[Can I use it on Windows?|use it in a browser]].
- **On your phone.** You can [share a session](https://docs.warp.dev/agents/cli-agents/remote-control/) and steer it from a phone browser. With Regular Staff, you use the [[iPhone|iPhone app]], which is a beta, or the browser version, also on Android. On your Home Screen, the browser version [[Notifications|can notify you]].

## What about Warp Factories?

[Factories](https://docs.warp.dev/factories/) also works in steps. It comes with [ready stages](https://docs.warp.dev/factories/how-factories-work/): an agent reviews the change, a person approves a plan when a task needs one, and what waits for you is in a list called [Waiting on you](https://docs.warp.dev/factories/factory-home/). It is better for a team: it takes work from Slack, GitHub or Linear, it runs in Warp's cloud while your computer is off, and the team can keep its process as code.

It [costs money](https://www.warp.dev/pricing) for each hour that an agent works, plus the AI model, and a ChatGPT or Claude plan [does not work there](https://docs.warp.dev/factories/harnesses/). To start, its site asks you to [request early access](https://www.warp.dev/factories).

Regular Staff is free, and you pay your AI company, with the plan that you may have already. It is [[Install it|an app that you download]]. Run your agents on your Mac with an Apple chip, in the cloud, or both. In the cloud, they work day and night with your laptop closed: you rent a server, and [[Does my computer have to stay on?|the app sets it up]]. Your code must be [[Projects and code|on GitHub]].

## Which one to choose

- **Warp terminal:** you want to work beside your agents and say each next step.
- **Warp Factories:** you want to build a process for a team, which runs in Warp's cloud.
- **Regular Staff:** you want agents to do your jobs, check each other and learn how you like it. It is made for one person, on code and on all other work.

You can also keep Warp as your terminal and give Regular Staff the jobs. Claude Code or Codex can use [[Can I use my Claude or ChatGPT plan?|the same plan]] in both.

_Checked on 25 December 2026. What we say about Warp comes from its [website](https://www.warp.dev/) and its [docs](https://docs.warp.dev/). It changes often, so check there for what is new._
