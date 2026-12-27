---
description: One place to choose what your agents can do, and what they ask you first.
---
You choose in one place what your agents can do in your accounts and what they ask you first. Every agent starts with that choice, whichever computer it works on, and you can change it on any day.

## In your accounts

Open **Settings**, then [[Connections]]. For each account you choose what your agents must ask you. A new account, such as your mail, starts on **Ask before changes**: reading goes ahead, and a change asks first. GitHub starts on **No permissions**, so agents push their code without a question. You can set it to **Ask before changes** too.

## On the computer

Your agents get on with the job here too, with the files and programs of the computer that they work on. Pick how:

| You choose | What happens |
| --- | --- |
| **They go ahead** | Claude Code and Codex start this way, with full access to the computer. You are asked about a plan, a design or a result, and not about each command. |
| **They ask first** | [Claude Code asks you](#make-claude-code-ask) before it changes a file or runs most commands. |
| **They go ahead, except where you say** | [A rule](#set-a-rule-for-one-command) keeps single commands for you, in Claude Code and in Codex. |

You also choose [what is there for them to use](#choose-what-an-agent-can-reach).

## Make Claude Code ask

One line in Claude Code's own settings makes it ask you before it changes a file or runs most commands. The question waits for you in [[Review]]. Simple steps, such as listing files, need no question.

1. On the computer where your agents work, open the file `~/.claude/settings.json`. If it is not there, make it.
2. Put this in it. If the file has settings already, add these to them.

   ```json
   {
     "permissions": {
       "disableBypassPermissionsMode": "disable",
       "allow": [
         "Bash(panels ticket show *)",
         "Bash(panels ticket propose *)",
         "Bash(panels recap *)",
         "Bash(panels send-message *)",
         "Bash(panels file get *)"
       ]
     }
   }
   ```

3. Save the file, and start a new conversation with the agent.

The first line inside `permissions` makes Claude Code ask. With the lines under `allow`, agents can read their job and report without a question. This choice is for Claude Code. In Codex, a rule keeps single commands for you: see the next part.

This helps you to set it up well:

- **Fewer questions.** The work waits for each answer. If a command that you trust asks too often, add a line for it under `allow`, such as `"Bash(npm test *)"`. Put a comma between the lines.
- **More than one computer.** The file counts for the computer that it is on, also when you use Claude Code there yourself. If your agents work on [[More machines|more machines]], add the lines on each one.
- **Dangerous mode.** Leave it off in Settings, as it is at the start. When it is on, it answers these questions for you.

## Set a rule for one command

You can also leave the rest as it is, and choose single commands. A rule covers the command as you write it.

**In Claude Code**, use the same file. With this, it asks before it pushes code, and it cannot run the command that publishes a package:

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

The [[Stages]] of a piece of work decide when it comes to you. The choices on this page decide what an agent can open and what it asks on the way. Some other agents ask first, as they come. If you want them to go ahead too, turn on **Dangerous mode** in Settings.

For where your work goes and who can see it, read [[Privacy and security]].
