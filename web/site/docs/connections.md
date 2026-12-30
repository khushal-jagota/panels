---
description: One place for all your accounts. Connect each one once, choose how it is used, and every agent has it.
---
All your accounts are in one place, and so is what your agents can do with them. You connect an account once, such as your mail, your calendar or your code on GitHub, and choose how it is used. Every agent then starts with exactly that, whichever AI it is and whichever computer it works on.

So you do not set up each agent, or each computer, again. Regular Staff uses the login for the agent and does not give it to the agent. This is the door to almost all of [[What your staff can do|what your staff can do]].

How much you allow is your choice:

- **All of it.** Your agents read, write, send and change things without a question. You have the least to do.
- **Some of it.** They read freely, and ask you before they change something. A new account starts this way, except GitHub.
- **A small part.** You allow single tools, and turn off the rest. For the computer itself, [[Permissions]] shows how to allow less.

You can start small and allow more when you see how the work goes.

## Why it exists

Say you want to tell Sam that Friday's meeting moved to 3 pm. An agent without your mail can only write the text. You copy it, paste it and send it yourself. With your mail connected, the agent sends it, and you can have it ask you first.

## Connect an account

Open **Settings**, then **Skills and connections**. Find the service and press **Connect**. Then sign in, or paste a key, as the screen asks. You can choose from [[What you can connect|more than 1,700 services]]. You do this once, and every agent on every computer can use the account. A [[More machines|machine that you added]] keeps a copy of the login, so its agents can use it for a time while your main computer is off.

An agent can also ask you. If it needs your mail and no account is connected, a card appears in its chat, and you sign in from there.

- **Google.** The first time, the app takes you through four steps, partly on a Google page. You do them once for each Google account, for Gmail, Calendar and Drive.
- **GitHub.** The screen shows a code. Press **Open GitHub** and type the code there. `git` and `gh` then work for your agents on every computer. This is for github.com only.
- **Slack.** Paste a key, or sign in with an app that you make.
- **Not in the list.** Choose **Something else** and give the address of its MCP server.

## When an agent must ask

A new account starts on **Ask before changes**. The agent reads your mail without a question. Before it sends the email to Sam, a card shows you what goes out and to whom. The card is in the chat and in [[Review]].

| Answer | What happens |
| --- | --- |
| **Allow once** | This one email goes out. |
| **Always allow** | Every agent can now send email with this account without asking. |
| **Always allow everything in Gmail** | Nothing asks for this account any more. |
| **No** | The email does not go out. |

GitHub starts on **No permissions**, so nothing asks and agents push their code by themselves. To be asked, change it to **Ask before changes**. A Worker in [[Claude's cloud and Codex Cloud|Claude's cloud or Codex Cloud]] pushes by itself with both choices.

## Choose how much asks

Each account has one of three settings:

| Setting | What happens |
| --- | --- |
| **No permissions** | Nothing asks. The agent can read, send, change and delete. |
| **Ask before changes** | Reading goes ahead. A change asks first. A tool that may change something counts as a change. |
| **Custom** | You set each tool to **Allow**, **Ask first** or **Off**. A tool that is Off is blocked. |

For your mail, this can mean that agents read freely and ask before they send, and the tool that deletes is Off.

[[The Boss]] can change what an account allows too. The change applies at once, the chat shows it, and you can press **Undo**. Only you can answer a card.

**Dangerous mode for connections** stops the questions for all accounts at once. A tool that is Off stays blocked. Only you can turn it on, and it is separate from the Dangerous mode in [[Permissions]].

An agent can also save a [[Scripts that watch for you|script]] that watches an account. Through the connection, the script can only read.

## Charts that update themselves

Say you want to see the orders of your shop by week. Connect your shop here. Then ask your [[Managers|Manager]]:

> Show the orders of our shop by week on your page.

The Manager writes a small script that reads the orders through the connection. The next time that you open its page, the chart is there.

The number comes new once a day. If you want it at once, ask the Manager. The script runs where your Regular Staff lives, on your Mac or in the cloud.

## Accounts that you connected somewhere else

If you connected your mail inside your own Claude or ChatGPT account, your Claude or Codex agents can use it from there. It does not go through Connections, so the settings here do not apply to it. The same is true for an MCP server that you set up in those tools yourself. To put a service under these settings, remove it there and connect it here.

These settings are for connected accounts. For the computer itself, see [[Permissions]].

## Keys and voice input

With one key, you can [[Speak your messages|speak your messages]].

**Keys**, on the same screen, holds keys that agents and scripts use by name. [[Permissions]] says what that protects.

Voice input needs one of them, a Groq key. In **Settings**, **Skills and connections**, under **Keys**, press **Add a key** and give it the exact name `Voice transcription`. If the key is missing, the app tells you after you record.
