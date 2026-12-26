---
description: Each Worker changes its own copy of your code from GitHub. Push what it must see, and pull what it made.
---
Each [[Workers|Worker]] gets its own copy of your code from GitHub, on its own branch. So you go on working in your files, and as many Workers as you like work at the same time.

The copy is where a Worker does its job. [[Permissions]] shows how to choose what an agent can reach.

## Push what the Worker must see

The copy has only what is on GitHub. If the work builds on your latest edits, commit and push them before you ask. If they are not ready for your main branch, push them on a branch of their own, and [start from that branch](#details).

Your secrets stay with you: a file that Git ignores, such as `.env` with your keys, is not in the copy. If the Worker needs a key, it asks you for it with a card in the chat. [[Permissions]] says what the card protects.

## Say which code

A project is how Regular Staff knows which code to copy.

1. Connect GitHub once, in the setup or later. Open **Settings**, **Connections**, find GitHub and press **Connect**.
2. Open **Settings**, **Projects**, press **Add repositories** and choose your code. Each repository that you choose becomes a project, unless you choose **One project together**.

A Worker takes the project of its [[Managers|Manager]]. The Manager from the [[Packages|Coding package]] starts without one, so tell it in the chat which project is its job.

## Several repositories in one project

Your app and its server are often two repositories. Choose **One project together**, and a [[Workers|Worker]] can get both and change them in one job. Its page shows, under **Code**, each repository with its branch and its pull request. In **Settings**, **Projects**, you choose when a Worker takes each one.

## Get the change back

The finished change goes back to GitHub in the way that your project works, often as a pull request. Your own folder has it only after you pull. [[Ship a change to your code]] takes one change through each step.

## Details

**Another starting branch.** A copy starts from the main branch of the project. To build on work that is not there, push that work on a branch and name it when you ask: "Start from the branch new-signup." The finished change then goes into that branch too, unless you say otherwise.

**The copy is temporary.** After the work is done, Regular Staff removes the copy. What is on GitHub stays. What was never pushed is gone at the latest seven days after the end. If you delete a Worker, it goes without that wait.

**Two Workers on the same lines.** See [[Can two Workers break each other's work?]]
