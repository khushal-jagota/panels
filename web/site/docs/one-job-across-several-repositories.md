---
description: Ask once, and one Worker makes the whole change, in your app and in its server.
---
Your customers can add a gift note to an order. The app has a box for it, and the server saves it with the order. The app and the server are two repositories, but you asked once, and one [[Workers|Worker]] built both sides.

## Ask for the whole change

Say what you want, and leave the split to your staff. Write to the [[Managers|Manager]] of your shop, or to [[The Boss]]:

> Let customers add a gift note to an order. They write it in the app before they pay, and we see it with the order.

The Worker gets its own copy of the app and its own copy of the server, side by side. It can read both and change both, so it writes the two sides to fit each other: what the app sends is what the server saves.

## Put the repositories in one project

A [[Projects and code|project]] tells your staff which code belongs together. You can leave this to The Boss:

> The app and the server of my shop belong together. Put them in one project.

It looks for them in the GitHub account that you [[Connections|connected]], and asks you if more than one fits.

You can also do it yourself:

1. Open **Settings**, **Projects** and press **Add repositories**.
2. Choose the app and the server.
3. Choose **One project together**, give it a name, such as "Shop", and press **Add**.

If the project is there already, open it and press **Add repositories** on its page.

## Choose what comes with every task

The page of the project lists its repositories. One of them is marked **Main**, and it is always there. For each other one, you choose:

- **In every task:** each new Worker gets it. This is right for the server, because most changes to the shop need it.
- **When needed:** a Worker gets it only if the work needs it. This is right for the website with your help pages.

A Worker can also get one in the middle of its work. Say the gift note needs a line in the help pages. The Worker can add that repository itself. You can do it too: on your computer, open **Code** on the page of the Worker, and press **Add** next to the name.

## See it all in one place

Open **Code** on the page of the Worker. It shows each repository of the job, with its pull request: the change, ready to read before it goes into your code. For each pull request you see how many lines were added and removed, and if it is open or merged. Press it to read it on GitHub.

On your iPhone, the page of the Worker has **Code** too.

## Bring it in

Each repository that changed gets its own pull request. For the gift note there are two: one for the app and one for the server. If the order matters to you, ask the Worker:

> Which one do I merge first, and why?

Here the server goes first, so that it can save a note before the app sends one. You can also ask the Worker to merge both in the right order. [[Ship a change to your code]] takes a change through each step.
