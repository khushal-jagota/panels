---
description: Orca keeps you close to the agents and the code. In Regular Staff, a Manager runs the agents for you, checks them and learns how you like it.
---
Orca keeps you close to your agents and your code. In Regular Staff, a Manager runs the agents for you: it hands out the jobs, checks them and learns how you like things. You judge the plans and results that you choose to see.

Both are free apps that run agents such as Claude Code and Codex on your own computer, with your own plan, and both tell you what needs you. The difference is the part that you play.

## Who says yes

An Orca [Bot](https://orca.dev/bots), which is an AI teammate, can ask you before it builds. Many of its ready-made Bots [do this](https://orca.dev/docs/bots/use-cases), and you can tell any Bot when to ask. Orca also has [Orchestration](https://orca.dev/docs/cli/orchestration), still experimental: one agent splits a job into tasks, starts other agents on them and can hold a task until a question has an answer.

In Regular Staff, a job has set steps from the start, called [[Stages|stages]]. For each one you choose who says yes: you, a [[Managers|Manager]] that can send the work back, or no review at all. A Manager is an agent that looks after one line of work, such as your shop.

## One change, step by step

Say you want a search box for your shop.

**In Orca,** you ask a Bot, and you can tell it to show you a plan first. It can give the code to another agent, which works in its own copy. You read what changed, try it in the browser and comment on the lines that you want different.

**In Regular Staff,** you add the [[Packages|Coding package]], which gives you a Manager for your code. You write to it:

> Add a search box to my shop. Show me the plan, and show me the finished search before you merge it.

1. The Manager starts a [[Workers|Worker]] that has this one job.
2. The Worker reads your code and brings you a plan. The search will leave out products that are sold out. That is a fair guess, but people come back for those products. You write "Show them, marked Sold out" and send the plan back. Nothing is built yet.
3. You approve the new plan. The Worker builds the search and shows you the result. A search for "mug" finds your mugs, but "mugs" finds nothing. You send it back with one note: "Find them both ways."
4. The Worker repairs it. You approve, the change goes into your code and the job is done.

Now say you have ten changes like this one. The Manager answers the steps that you gave it, and what you kept waits for you in one list, [[Review]]. That is what we mean by **More agents. Less to watch.**

The shop also has mail to answer and orders to follow. A Manager can look after those in the same way, and write down what you tell it. [[How Regular Staff becomes more autonomous without you losing control]] says more.

## Where Orca is better

- **Work in the code.** [Orca](https://orca.dev/) has an editor and a [browser](https://orca.dev/docs/browser/overview) inside, and you can [comment on single lines](https://orca.dev/docs/review/annotate-ai-diff) of what an agent changed.
- **Jobs from where you work.** Its [Bots](https://orca.dev/bots) are AI teammates that keep a memory. They take jobs from Slack or Telegram, and can start on their own from a new email or issue.
- **Windows.** You can [install it](https://orca.dev/docs/install) there. Regular Staff [[Can I use it on Windows?|works on Windows in a browser]].
- **The phone.** It has apps for [iPhone and Android](https://orca.dev/docs/mobile) that send you alerts.

## Which one to choose

**Choose Orca** if you like to be in the work: to open each agent's copy, edit the code yourself and steer. Choose it too if you want your team to ask for jobs in Slack.

**Choose Regular Staff** if you would sooner say what you want, decide at the steps that matter to you and leave the running to a Manager. It is [[Install it|an app that you download]]. Run your agents on your Mac with an Apple chip, in the cloud, or both. In the cloud, they work day and night with your laptop closed: you rent a server, and [[Does my computer have to stay on?|the app sets it up]]. From your phone, use the [[iPhone|iPhone app]], which is a beta, or the browser version, also on Android. On your Home Screen, the browser version [[Notifications|can notify you]].

_Checked on 25 December 2026. What we say about Orca comes from its [website](https://orca.dev/) and its [docs](https://orca.dev/docs). It changes often, so check there for what is new._
