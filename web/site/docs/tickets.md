---
description: One job, written down, with what you asked and what was decided.
---
A Ticket holds one job, so that you do not have to hold it in your head: what you asked for, what was made and what was decided. One [[Workers|Worker]] does it. The Ticket is the job, and the Worker is the agent that does it. The two go together, so the app shows them as one and calls it a Worker. Open a Worker, and you see its Ticket and your chat with the agent.

## Why a chat is not enough

A chat gets long. You ask for one thing, the agent has questions, you change your mind, it tries something, you correct it. A few days later you want to know what you asked for, or why it was built that way. The answer is somewhere in there, and you have to read to find it.

A Ticket keeps the answer in one place. It has a short list of [[Stages|stages]], and each stage ends with a result. The first is the Brief, which says what you want and why. After the last one, the job is Done. For each stage, the Ticket keeps the result and who said yes to it, or that it went on by itself. A result that was sent back stays too, with the note. You can read the job from top to bottom without reading the chat.

It also helps the agent. If a Worker has to start again, the new chat begins from the Ticket, so you do not have to explain the job a second time.

## One job from start to Done

You do not fill in a form. You say what you want to [[The Boss]] or to a [[Managers|Manager]], and it makes the Ticket and starts the Worker.

This example uses the Coding package. You write to the Manager of your app:

> Show on each invoice when it was last changed. People ask us if they have the newest one. Do not change the printed invoice. Show me What Changes, and the Implementation before you merge it.

The Ticket then goes through four stages. You asked to see two of them.

| Stage | What the Ticket now keeps | Comes to you? |
| --- | --- | --- |
| **Brief** | What you want, why, and what must stay as it is. The Manager writes it from your words. | No |
| **What Changes** | What will be different: where the date will show, and what stays as it is. | Yes |
| **Implementation** | The finished change, how it was checked, and what was not checked. | Yes |
| **Consequences** | What happened to the change: it is merged into your code. | No |

Suppose that the first What Changes puts the date in the list of invoices, and you wanted it on the invoice itself. You send it back with a note that says so. The Worker does the stage again, and you approve the new one. The Ticket now holds what you agreed to.

After Consequences, the Ticket is Done. A week later, somebody asks why the printed invoice has no date. You open the Worker and read its Brief. The answer is there: you asked for the printed invoice to stay as it was.

Your own jobs can have other stages, and you choose who decides each one. [[Reviewers]] says how, and [[Ship a change to your code]] follows a code change step by step. A job can also start on a [[Schedules|schedule]].

## Pause, delete and keep

- **Pause.** On the Worker, choose **Move to backlog**. No new step starts until you press **Resume**. A step that already runs goes on.
- **Wait.** Ask The Boss or the Manager to make this Ticket wait for another one. The Ticket then shows **Blocked by**, and leaves the sidebar until the other one is done.
- **Delete.** **Delete Worker…** removes the Ticket, its results and its files for good. Code that is already merged stays.
- **Keep your files.** After Done, you can still read the Brief and the results. The files that the Worker made are removed seven days later, so save the ones that you want.
