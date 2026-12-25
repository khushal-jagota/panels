---
description: What an agent can touch on your computer, and how to give it less.
---
An agent runs as you. It can reach what your account on that computer can reach: your files, your sign-ins and your tools. With Claude Code and Codex, it uses them without asking you first.

Know this before you start. If that is too much, you can give it less, as shown below.

## Why agents have access

An agent does real work because it uses your real things. It edits your code, runs your checks and opens your pull request. Without that access it can only give advice.

## What stops and what does not

[[Stages]] decide when work goes on. A Worker hands in a plan, and the next stage waits for your yes. This is how you steer the work.

A stage is not a lock. It does not limit which files an agent can open or which commands it can run while it works.

## When an agent asks you

It depends on the agent.

- **Claude Code and Codex**, as Regular Staff starts them, do not ask before they use their tools. Rules that you set in those tools can still make them ask. This differs from how you may know them on their own.
- **Other agents** have their own rules. Some ask before a command, some do many things without asking.

When an agent does ask, the question comes to [[Review]] and waits for your answer.

## Dangerous mode

Dangerous mode says yes to those questions for you. Then no agent stops to ask permission, and nothing stops a harmful command. It is off by default. Only you can turn it on, in Settings.

Leaving it off does not make Claude Code or Codex ask.

## How to give an agent less

- **Use a separate account.** Run your agents in their own user account on the computer, or on a [[More machines|machine]] of their own, such as a small server. Sign in there only to what the work needs.
- **Limit the sign-ins.** An access key that can only read cannot delete.
- **Keep release keys away.** If your agents cannot reach the keys that publish your product, they cannot publish it. See [[Does it release things without asking me?]]

## API keys

If an agent needs a key for another service, it asks for it with a card in the chat. You type the key into the card, and the agent uses it by its name. The key does not go into the chat.

This keeps the key out of sight, not out of reach: a script that the agent runs can still read it.

For where your work goes and who can see it, read [[Privacy and security]].
