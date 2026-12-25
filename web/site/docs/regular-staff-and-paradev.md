---
description: Paradev is for working close to the code with many agents. Regular Staff is for giving out jobs and deciding at the steps that you chose.
---
Paradev, which was called Superset, is for working close to the code with many agents. Regular Staff is for giving out jobs and judging what comes back, at the steps that you chose.

Both run agents such as Claude Code and Codex with your own account, many at once, each on its own copy of your code. So the choice is about the part that you want to play.

## In Paradev, you run the work

In [Paradev](https://paradev.com/), each task gets a workspace, with its own branch and its own agents. Say you want people to download their invoices from your app:

1. You make a workspace and tell an agent what you want.
2. The agent works. In a chat, it can stop to ask a question, for permission or for you to review its plan, and Paradev [marks the workspace](https://docs.paradev.com/agent-status).
3. You [read the changes](https://docs.paradev.com/diff-viewer), say what comes next and open a pull request.

You can also tell one agent to [direct the others](https://docs.paradev.com/orchestration). It starts them, follows them and checks their reports, and you review each branch.

## Where Paradev is better

- **Close to the code.** You read each change, edit files and merge the pull request inside the app.
- **With your computer off.** Its paid plans have [cloud workspaces](https://docs.paradev.com/cloud-workspaces). Regular Staff runs on your own computer or server, which [[Does my computer have to stay on?|must stay on]].
- **On your phone.** It has [apps for iPhone and Android](https://docs.paradev.com/mobile), where you can comment on single lines. They need the Pro plan. Our iPhone app is a beta that needs Tailscale, a private network for your own devices, and it sends no notifications. We have no Android app. Our browser version, added to your Home Screen, [[Notifications|can notify you]].
- **For a team,** and on Intel Macs.

Paradev is [free for one person](https://paradev.com/pricing) on their own computer. Pro is $20 a month for each person. Regular Staff is free. With both, you pay your AI company.

## In Regular Staff, you give a job

With five branches open, keeping track of them becomes your work. So take the same invoices. You add the [[Packages|Coding package]], which gives you a [[Managers|Manager]]: an agent that looks after your app. You write to it:

> Let people download their invoices. Show me the plan, and show me the finished change before you merge it.

1. The Manager starts a [[Workers|Worker]] that has this one job.
2. The Worker reads your code and brings you a plan: a download button on each invoice. That is a fair guess. But your customers send a whole year to their accountant, so you send the plan back and say so. Nothing is built yet.
3. The new plan also has one button for all invoices of a year. You approve it.
4. The Worker builds it, checks it and shows you the finished change. The files are named with a number only, so you send it back with one note: "Put the date in the name of each file."
5. The Worker repairs that and shows you again. You approve, the change goes into your code, and the Worker is done.

## With ten jobs

For each step, you choose who says yes: you, a Manager that can send the work back, or nobody. These are the [[Reviewers]].

What waits for you, from all your jobs, is in one list, [[Review]]. That is what we mean by **More agents. Less to watch.** You do not follow ten branches. You see the decisions that you kept.

These steps set the order of the work. They do not lock anything: [[Permissions]] says what an agent can reach.

## Which one to choose

**Choose Paradev** if you like to have your hands in the code, work in a team, or need the work to go on while your computer is off.

**Choose Regular Staff** if you want to judge plans and results, and your agents can run on a Mac with Apple silicon or a Linux server that stays on. From Windows, you [[Can I use it on Windows?|use it in a browser]].

You can also keep both: write the code that you care most about in Paradev, and give Regular Staff the other jobs. Your plan's limits count for both.

_Checked on 25 December 2026. What we say about Paradev comes from its [website](https://paradev.com/) and its [docs](https://docs.paradev.com/). It changes often, so check there for what is new._
