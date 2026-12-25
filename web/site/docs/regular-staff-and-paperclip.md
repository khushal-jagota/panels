---
description: Paperclip is for running a company of agents. Regular Staff is for handing out jobs and deciding at the steps you choose.
---
Paperclip is for running a company of AI agents toward a goal. Regular Staff is for handing over jobs, and judging each one at the steps that you chose.

The two are close. Both are free and use your own AI accounts, such as Claude or ChatGPT. Both run agents on your computer or a server. In both, a person or an agent can check work and send it back.

## In Paperclip, you run a company

[Paperclip](https://paperclip.ing/) gives your agents an org chart, goals, tasks and budgets. Its makers put it as ["Manage business goals, not pull requests"](https://github.com/paperclipai/paperclip).

You name the company and hire its first agent, the CEO. Then you [talk through what you want](https://docs.paperclip.ing/guides/getting-started/your-first-company/) with it, and it suggests a task. The CEO can hand work to other agents and ask to hire more. You set the direction and [approve the big calls](https://docs.paperclip.ing/guides/day-to-day/approvals/), such as a strategy.

## Where Paperclip is better

Choose Paperclip if you want that company. It is built for it, and it does these things better:

- **Review stages that the app enforces.** You name a reviewer or an approver on a task, and [the app sends the work to them](https://docs.paperclip.ing/guides/power/execution-policy/) before the task can count as done.
- **Spending limits.** If you pay for each use, a [monthly budget can pause an agent](https://docs.paperclip.ing/guides/day-to-day/costs/) when it reaches the limit.
- **More kinds of agents.** It also runs [others](https://docs.paperclip.ing/guides/org/agent-adapters/), such as Cursor and OpenClaw.
- **Several people.** You can [invite others](https://docs.paperclip.ing/guides/org/members-and-access/) into the same company.
- **Windows.** It [runs on Windows](https://docs.paperclip.ing/guides/welcome/what-is-paperclip/) too.

## In Regular Staff, you give out jobs

Say you have a shop on the web, and people order things that are gone. You add the [[Packages|Coding package]], which gives you a [[Managers|Manager]]: an agent that looks after your shop. You write to it:

> Show which products are sold out. Show me the plan, and show me the finished change before you merge it.

1. The Manager starts a [[Workers|Worker]] that has this one job.
2. The Worker reads your code and brings you a plan: hide the sold-out products. That is a fair guess, but you want people to see them. You send the plan back: "Keep them in the list, with a Sold out label." Nothing is built yet.
3. You approve the new plan.
4. The Worker builds the change, checks it and shows it to you.
5. You see that on a phone the label covers the price. You send it back with that one note.
6. The Worker repairs it. You approve, the change goes into your code, and the job is done.

Paperclip can do this too. You turn on [Plan mode](https://docs.paperclip.ing/guides/day-to-day/work-modes/) for a plan first, and set yourself as the approver of the task. In Regular Staff, a change comes with its [[Stages|steps]] from the first job, and each step has a [[Reviewers|Reviewer]]: you, a Manager or nobody.

That matters when the jobs add up. With ten of them, the Manager checks the steps that you gave to it and sends weak work back. You see the steps that you kept, in one list, [[Review]]. **More agents. Less to watch.**

## Which one to choose

Decide which part you want: to run the company, or to decide on the work.

| | Paperclip | Regular Staff |
| --- | --- | --- |
| **You look after** | A company: its goals, agents and budgets | Your jobs, and the steps that you kept |
| **A plan before the work** | You choose Plan mode | A step of the job |
| **To install** | [A terminal command](https://docs.paperclip.ing/guides/getting-started/installation/), with Node.js | [[Install it\|A Mac app]], or one command on a Linux server |
| **On Windows** | It runs there | The browser, with the agents on a Mac or Linux server |

You can also use both: keep your company in Paperclip, and give the changes to your shop to Regular Staff.

When you run either one yourself, the computer that runs your agents must stay on.

_Checked on 25 December 2026. What we say about Paperclip comes from its [docs](https://docs.paperclip.ing/) and its [repository](https://github.com/paperclipai/paperclip). It changes often, so check there for what is new._
