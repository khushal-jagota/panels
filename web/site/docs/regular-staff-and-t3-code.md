---
description: T3 Code is for steering your agents yourself. Regular Staff is a staff that runs the jobs for you, checks them and learns how you like it.
---
T3 Code is a very good app for steering your agents yourself. In Regular Staff, a Manager runs them for you: it hands out the jobs, checks them and learns how you like things, and you look only at the steps that you chose. So you work one level higher, and go into the detail where you want to.

Both are free apps that run agents such as Claude Code and Codex on your own computer, with your own sign-in. So the choice is about how you want to work.

## In T3 Code, you steer each thread

In [T3 Code](https://t3.codes/), each task gets its own thread, which is a chat with one agent. Say you want a button in your app that copies the link of a page:

1. You start a thread and ask for the button.
2. The agent works. It can ask you a question, or ask for permission, depending on how you set it.
3. When it is done, you read what it changed. You can comment on single lines.
4. You say what comes next: repair this, commit it, open a pull request.

All your threads are in one list, also those on other machines. An agent can hand parts of its task to other agents. You decide where each thread goes.

## In Regular Staff, you give a job

One thread is easy to steer. With five, you must remember where each one is, judge what it made and tell it the next step. That becomes your work.

So take the same button. You add the [[Packages|Coding package]], which gives you a [[Managers|Manager]]: an agent that looks after your app. You write to it:

> Add a button that copies the link of a page. Show me the plan, and show me the finished change before you merge it.

1. The Manager starts a [[Workers|Worker]] that has this one job.
2. The Worker reads your code and brings you a plan. It puts the button in the menu. That is a fair guess, but you want it next to the title, so you send the plan back. Nothing is built yet.
3. The new plan puts the button next to the title. You approve it.
4. The Worker builds the button and checks it. You did not have to say that building comes next.
5. It shows you the finished change. You approve it.
6. The change goes into your code, and the Worker is done.

You chose two places where the work needs your yes: the plan and the finished change. The Manager can check the other steps and send work back. What waits for you, from all your jobs, is in one list, [[Review]].

That is what we mean by **More agents. Less to watch.** A sixth job does not give you a sixth chat to steer. It brings you a plan or a result when it is your turn to decide. And the app is [[How Regular Staff reduces cognitive load|designed for a clear head]]: one thing comes to you at a time, with the work itself in front of you, and the rest stays quiet.

The work does not have to be code. A Manager can also look after your mail or your next event. It can [[Schedules|start by itself]], and it writes down what you tell it, so you say a thing one time.

## T3 Code can work in steps too

T3 Code has [Workflows](https://t3.codes/docs/workflows). A workflow is a script of steps, and it can stop to ask for your approval. You write the script, or an agent writes it for you. Workflows are experimental and off at the start.

Choose this if you want to design your own process as code. Choose Regular Staff if you want steps for code that are ready, and Managers that find the way for all other work.

## Where T3 Code is better

Choose T3 Code if you like to steer each thread yourself. It does these things better than we do:

- **On your phone.** It has apps for iPhone and Android, and they can [tell you when an agent finishes or needs you](https://t3.codes/docs/mobile-notifications). For that, you sign in to T3 Connect, its connection service. With Regular Staff, you use the [[iPhone|iPhone app]], which is a beta, or the browser version, also on Android. On your Home Screen, the browser version [[Notifications|can notify you]].
- **On Windows.** It has a Windows app. Regular Staff runs on a Mac with Apple silicon or on Linux, and from Windows you [[Can I use it on Windows?|use it in a browser]].
- **Close to the code.** You can [read each change and comment on its lines](https://t3.codes/docs/diffs) inside the app.

## Which one to choose

| | T3 Code | Regular Staff |
| --- | --- | --- |
| **You want to** | Steer each agent | Hand out jobs and decide at chosen steps |
| **The next step comes from** | You, or a workflow that you set up | The steps of the job |
| **Who checks the work** | You read it, or ask another agent to | You or a Manager, as you choose for each step |
| **On a phone** | iPhone and Android apps | An iPhone beta, or the browser |
| **On Windows** | An app | The browser, with the agents on a Mac or Linux server |

Regular Staff is [[Install it|an app that you download]]. Run your agents on your Mac with an Apple chip, in the cloud, or both. In the cloud, they work day and night with your laptop closed: you rent a server, and [[Does my computer have to stay on?|the app sets it up]].

_Checked on 25 December 2026. What we say about T3 Code comes from its [website](https://t3.codes/) and its [docs](https://t3.codes/docs). It changes often, so check there for what is new._
