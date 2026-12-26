---
description: Yes, in your browser. Your agents run on a Mac or a Linux server, not on Windows.
---
Yes, in your browser. You install Regular Staff on a Mac or a Linux server, and not on Windows itself, and then you do everything from your PC.

## Why

The computer that you install it on does more than show your work. It runs your agents, and that part works only on a Mac with Apple silicon or on Linux. Your PC is where you give out work, answer questions and approve what comes back.

## What to do

**If you have a Mac,** [[Install it|install Regular Staff]] on it. The Mac does the work, so read [[Does my computer have to stay on?]]

**If you have only Windows,** rent a Linux server and [[Install it|install Regular Staff]] there. You do not need a Mac for this: you run one command on the server.

In both cases, your PC reaches it through Tailscale, a private network for your own devices. [[Your other devices]] shows how to connect.

## Your code

Your agents work on the Mac or the server, so they do not see the files on your PC. Put your project on GitHub, and connect GitHub in Regular Staff. The agents take the code from there. [[Projects and code]] says more.

Check one thing before you rent a server: your project must build on a Mac or on Linux. If it builds only on Windows, your agents can change the code, but they cannot build it or test it.
