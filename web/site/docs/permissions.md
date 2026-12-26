---
description: Choose what your agents ask you, and what they can reach.
---
You decide how much your staff does without you, and you can change it on any day.

At the start, Claude Code and Codex have full access to the computer that they work on. Both programs offer this mode themselves, and it lets an agent finish a job while you do something else. So you are asked about a plan, a design or a result, and not about each command.

If you want to be asked more, or want an agent to reach less, choose it here:

| You want to | What to do |
| --- | --- |
| **Say yes to each change in an account,** such as your mail | It starts that way. See the next part. |
| **Say yes to commands and file changes** | Make Claude Code ask |
| **Keep one command for yourself** | Set a rule for it |
| **Keep some files or accounts to yourself** | Choose what an agent can reach |

## Choose what your accounts ask

In **Settings**, [[Connections]], you choose for each account what your agents must ask you. A new account, such as your mail, starts on **Ask before changes**: reading goes ahead, and a change asks first. GitHub starts on **No permissions**, which means that nothing asks. You can set it to **Ask before changes** too.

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

The first line inside `permissions` makes Claude Code ask. With the lines under `allow`, agents can read their job and report without a question.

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
- **Give the agents a computer of their own,** such as a spare Mac or a Linux server. [[Install it]] there, and [[Your other devices|use it from your own computer and phone]].

## How this fits with your reviews

The [[Stages]] of a piece of work decide when it comes to you. The choices on this page decide what an agent can open and what it asks. Some other agents ask first, as they come. If you want them to go ahead too, turn on **Dangerous mode** in Settings.

For where your work goes and who can see it, read [[Privacy and security]].
