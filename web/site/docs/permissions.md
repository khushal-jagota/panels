---
description: One place to choose what your agents can do, and what they ask you first.
---
You choose in one place what your agents can do in your accounts and what they ask you first. Every agent starts with that choice, whichever computer it works on, and you can change it on any day.

## In your accounts

Open **Settings**, then [[Connections]]. For each account you choose what your agents must ask you. A new account, such as your mail, starts on **Ask before changes**: reading goes ahead, and a change asks first. GitHub starts on **No permissions**, so agents push their code without a question. You can set it to **Ask before changes** too.

## On the computer

Your agents get on with the job here too, with the files and programs of the computer that they work on. Choose how, for each agent program, such as Claude Code or Codex:

1. Open **Settings**, then **Managers and staff**.
2. Under **Agent programs**, find the program and choose its mode.

The modes have the names that the program itself gives them. Each one says in a line when it asks you.

| Program | It asks you | It checks itself | It goes ahead |
| --- | --- | --- | --- |
| **Claude Code** | **Manual**, or **Accept edits**, which changes files by itself | **Auto** | **Bypass permissions** |
| **Codex** | **Ask for approval** | **Approve for me** | **Full access** |

Claude Code and Codex start in the mode that goes ahead, so you are asked about a plan, a design or a result, and not about each command. In another mode, the question waits for you in [[Review]], and the work goes on after your answer.

A Worker in [[Claude's cloud and Codex Cloud|Claude's cloud or Codex Cloud]] works on the computers of its maker, so these modes do not count there, and it pushes its code without a question.

When a program asks you first, this goes with it:

- A new or changed command asks once.
- A change to the settings of an agent program asks.
- A page has the access of the agent that wrote it.
- The answers of a page show before they go to the agent.

**Dangerous mode** is a switch of its own, on the same screen. When it is on, Regular Staff says yes to these questions for you. It is off at the start. **Dangerous mode for connections** is separate, and [[Connections]] says what it does.

You also choose [what is there for them to use](#choose-what-an-agent-can-reach).

## Set a rule for one command

You can also leave the mode as it is, and choose single commands. A rule covers the command as you write it, on the computer that has the file.

**In Claude Code**, put it in the file `~/.claude/settings.json`. With this, it asks before it pushes code, and it cannot run the command that publishes a package:

```json
{
  "permissions": {
    "ask": ["Bash(git push *)"],
    "deny": ["Bash(npm publish *)"]
  }
}
```

**In Codex**, a rule can block a command. Put this line in the file `~/.codex/rules/default.rules`:

```
prefix_rule(pattern = ["npm", "publish"], decision = "forbidden")
```

## Choose what an agent can reach

An agent works with the files, sign-ins and tools of the computer that it is on. So you can choose what is there:

- **Sign in only to what the work needs.** An agent can use the sign-ins that are on its computer.
- **Connect only what your agents need.** Every agent on every computer can use an account in [[Connections]]. Choose there what must ask you first.
- **Give a key that can only read,** if the job only reads. When an agent needs a key, a card appears in its chat. What you type there stays out of the chat, and a script that uses the key can read it.
- **Use a second GitHub account.** Invite it only to the code that the agents work on, and connect that one.
- **Give the agents a computer of their own,** such as a spare Mac, a server in the cloud or a [[Cloud computers|cloud computer for one task]]. For the first two, [[Install it|install Regular Staff]] there, and [[Your other devices|use it from your own computer and phone]].

## How this fits with your reviews

The [[Stages]] of a piece of work decide when it comes to you. The choices on this page decide what an agent can open and what it asks on the way.

For where your work goes and who can see it, read [[Privacy and security]].
