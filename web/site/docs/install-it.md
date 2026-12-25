---
description: Put Regular Staff on your Mac or on a Linux server, and give it a first task.
---
To install Regular Staff, you choose one computer to be its home. The home keeps your work and runs your agents. Your phone and your other computers connect to it.

On a Mac, you download an app and press a few buttons. Regular Staff is free. You pay your AI company on your own plan, as you do now.

## Choose the computer

| Home | Pick it if | What you give up |
| --- | --- | --- |
| **Your Mac** | You want the simplest start. Agents work with the files and apps on your Mac. | When the Mac sleeps, work stops. |
| **A Linux server** | Work must go on at night, or while your laptop is closed. | You rent a server. Your agents work there, and can also work on your Mac while it is awake. |

You can start on your Mac and move the home later, in Settings, Machines. [[Does my computer have to stay on?]] says more.

You also need an account with an AI company, such as Claude or ChatGPT. See [[AI accounts]].

## On a Mac

You need a Mac with Apple silicon and macOS 15 or newer.

1. [Download the Mac app](https://github.com/khushal-jagota/panels/releases/latest). The file to take ends in **.dmg**. It still has the older name, Panels.
2. Open the app. It asks where Regular Staff should live. Choose **This Mac**.
3. Wait. The app downloads the home, about 800 MB, and installs it. This can take a few minutes.

You need no terminal.

## On a Linux server

You need a server with an Intel or AMD processor, Ubuntu 24.04 or Debian 13, 2 GB of memory and 9 GB of free disk. You also need a [Tailscale](https://tailscale.com) account, a private network for your own devices. It is how you reach the server safely. See [[Your other devices]].

In the Mac app, choose **My server + this Mac**. Give the server's address and password, or leave the password empty if your Mac already has a key for the server. The app installs the home, adds the server to your Tailscale account and opens it. It does not save the password.

If you have no Mac, the [install notes](https://github.com/khushal-jagota/panels/blob/main/ops/mac-home/installation.md) give one command to run on the server.

## What happens next

The app opens its setup. You choose your agents, a model and a look for [[The Boss]], and the [[Packages|packages]] that you want. If you write code, you connect GitHub. Then you give a first task. You can change all of it later.

[[Your first piece of work]] takes you through it.

## Updates

The app tells you when a new version is there. Your home changes only when you press **Update**. Agents that are at work go on after it.

The Mac app itself can also install its own new version when you quit it.

## To remove it

This version has no button that removes a home from your computer. The [install notes](https://github.com/khushal-jagota/panels/blob/main/ops/mac-home/installation.md#stop-restart-and-backup) give the steps.
