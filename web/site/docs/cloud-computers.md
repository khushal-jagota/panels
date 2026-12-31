---
description: Say "run this in the cloud", and the task gets a computer of its own.
---
Give any task or [[Managers|Manager]] its own computer in the cloud. You ask for it in one sentence, and Regular Staff makes the computer, puts it to sleep when it has nothing to do, and removes it when the task is done.

For example, you tell The Boss: "Let people reset their password. Run this task in the cloud, and show me the plan first." The task gets a computer of its own and works there, and your own computer stays free.

## What goes on when your computer is off

If you close your own computer, the cloud computer goes on with the step that is running, for a time. A Codex task can also pause in the middle of that step. New messages and the next step wait for your computer. The work waits, and goes on by itself when your computer is back.

Say you close your laptop while the Worker writes the plan. The cloud computer goes on with the plan for a time, but you see it, and answer it, when your laptop is on again. For work all night and while you travel, put your whole staff in the cloud: [[Does my computer have to stay on?]]

## Start a task in the cloud

Ask an agent to run the task in the cloud. You can also open the task or the Manager, press **Move machine** and choose **Cloud**.

The first time, a card in the chat or on the task page says **Needs a setup**. Press **Set up**. If you started with **Move machine**, the button there says **Set up and move**. One sheet opens with three steps, and a step that you already did is ticked:

- **Fly.io**, the company that runs the cloud computers. You give your email and confirm a code. If you have no account, you make one there.
- **GitHub**, where the computer gets your [[Projects and code|code]].
- **Your agent**, which does the work. [Which agents work there](#which-agents-work-there) says what you sign in with.

You set up Fly.io and GitHub once. The agent step is once for each kind of agent, so if you later start another agent, you see that one step again. A task that was waiting then starts by itself.

## You do not look after the computer

Regular Staff makes one computer for each task or Manager that runs in the cloud. It sleeps when there is nothing to do and wakes when you send a message. The computer of a task goes away when the task is done. The computer of a Manager stays, asleep, while the Manager is archived, and goes away when the Manager moves off it or is deleted.

To see your cloud computers and what each one does, open Settings, Machines, **Cloud**. To use a second computer that you own, see [[More machines]]. To use the computers of Anthropic or OpenAI with your plan, see [[Claude's cloud and Codex Cloud]].

## What is on it

It gets your code from GitHub, the files of the task and your [[Connections]]. So its agents start with the same accounts and the same permissions as all the others. All of this goes away with the computer. Push the code that it must start from. Your lasting sign-ins to ChatGPT and Fly.io stay at home, but an agent that uses a key can read that key while it runs.

## Push what you want to keep

When the reset works, tell the Worker to push it, so that a copy is on GitHub. Until then, the work is only on the cloud computer.

Regular Staff does not delete a computer that holds work which is not pushed. Only you can delete it, after you see the list of that work.

## Which agents work there

| Agent | You use |
| --- | --- |
| Codex | Your ChatGPT plan. You sign in with ChatGPT in the setup. |
| OpenCode, Pi | Your ChatGPT plan. You sign in one time for each, through its own program. Install that first on the computer where Regular Staff lives: OpenCode 2.6.7 or newer, or Pi 1.11.0 or newer. |
| Claude | A key from Anthropic. You pay for what you use. |
| Antigravity | A Gemini key from Google. You pay for what you use. |
| Oh My Pi, Maki, MastraCode | One key from OpenAI for all three. You pay for what you use. |
| GitHub Copilot, Factory Droid, Qoder, Kilo Code, fx | A key from the company of the agent. |

Codex is the one that we have run there with a real account, on a ChatGPT plan, so it is a good one to start with. The cloud computer is the same for all of them.

To use your Claude plan in the cloud, give the task to [[Claude's cloud and Codex Cloud|Claude's cloud]].

## What it costs

A task costs a few cents for its computer, and an hour of work about 5 cents. This is our estimate from our own tasks. A long build costs more.

You pay Fly.io for the computer and your AI company for the agent. We take nothing. Nothing costs money before you connect Fly.io, and you see your bill there. On 30 December 2026, [Fly.io asks](https://fly.io/pricing):

| What | Price |
| --- | --- |
| Processor | $0.0385 for each hour of use |
| Memory | $0.021875 for each GiB that it uses for an hour |
| Disk while it is awake | $0.50 for each GiB in a month |
| Disk while it sleeps | $0.02 for each GiB in a month |

**You can start for free.** The Free plan of Fly.io begins with $1 of credit and needs no card. When you add a card, $5 of use is included each month. It has room for three of these computers, and the next task starts by itself when one is free. For more at the same time, the Developer plan has no monthly price, and you pay only for what you use.

A computer sleeps when its agent has nothing to do. It stays awake while an agent waits for a timer that it set.

**Usage** in Regular Staff counts [[Costs and limits|your AI plan]], and not the computers.
