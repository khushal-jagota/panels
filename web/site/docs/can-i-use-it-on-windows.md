---
description: Yes, in your browser. Your agents run on a Mac or a Linux server, not on Windows.
---
Yes, in your browser. You cannot install Regular Staff on Windows, so you install it on a Mac or a Linux server and open it from your PC.

## Why

The computer that you install it on does more than show your work. It runs your agents, and that part works only on a Mac with Apple silicon or on Linux. Your PC is where you give out work, answer questions and approve what comes back.

## What to do

Check one thing first. If your project builds or runs only on Windows, your agents cannot build it or test it, because they do not work on Windows.

**If you have a Mac,** [[Install it|install Regular Staff]] on it. The Mac does the work, so read [[Does my computer have to stay on?]]

**If you have only Windows,** rent a Linux server and [[Install it|install Regular Staff]] there. You do not need a Mac for this: you run one command on the server.

In both cases, your PC reaches it through Tailscale, a private network for your own devices. [[Your other devices]] shows how to connect.

## Your code

Your agents work on the Mac or the server, so they do not see the files on your PC. Put your project on GitHub, and connect GitHub in Regular Staff. The agents take the code from there. [[Projects and code]] says more.
