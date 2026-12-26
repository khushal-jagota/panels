---
description: Yes, in your browser. Your agents work in the cloud or on a Mac.
---
Yes, in your browser. Your agents work in the cloud or on a Mac, and you do everything from your PC. There is no app for Windows itself.

## Why

Regular Staff also runs your agents, and that part works on a Mac with Apple silicon or on Linux. Your PC is where you give out work, answer questions and approve what comes back.

## What to do

**In the cloud.** Rent a Linux server and [[Install it|run one command on it]]. Your agents then work day and night, also when your PC is off.

**On a Mac that you have.** [[Install it|Download the app]] there. Your agents work while that Mac is awake.

In both cases, your PC reaches it through Tailscale, a private network for your own devices. [[Your other devices]] shows how to connect.

## Your code

Your agents work on the Mac or the server, so they do not see the files on your PC. Put your project on GitHub, and connect GitHub in Regular Staff. The agents take the code from there. [[Projects and code]] says more.

Check one thing before you rent a server: your project must build on a Mac or on Linux. If it builds only on Windows, your agents can change the code, but they cannot build it or test it.
