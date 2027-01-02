---
description: The newest things that you can do with Regular Staff.
---
What you can do now, with the newest first.

## 1 January 2027

- **Use Regular Staff on Linux.** It is an app for Ubuntu, Debian, Mint and Fedora, and it installs with a double click. See [[Install it]].
- **Write to The Boss from Slack or Telegram.** Send a file on your way out and ask again later. It is one conversation with the app. See [[The Boss]].
- **Point at anything, and choose who gets it.** Mark a place in Regular Staff or in another app, and send it to a Worker, a Manager or The Boss. See [[Show a Worker your screen]].
- **Let your agents work in your iMessage.** They find a chat on your Mac and read what was said, with the names from your Contacts. See [[WhatsApp and iMessage]].
- **Say it once.** With Self-improving staff, your corrections become guidance for the next Worker, by themselves. See [[Self-improving staff]].
- **Change the agent program in the middle of a chat.** The new one gets a written handover, and you go on. See [[Talk to an agent]].

## 31 December 2026

- **Give a task its own computer in the cloud.** Say "run this in the cloud". It costs a few cents for most tasks. See [[Cloud computers]].
- **Run a task in Claude's cloud or Codex Cloud.** The Worker uses the computers of Anthropic or OpenAI, with the plan that you have. See [[Claude's cloud and Codex Cloud]].
- **Give every agent your skills.** Add a skill once, from your computer, a file or GitHub, and every agent on every computer has it. See [[Your skills]].
- **Let your agents answer on WhatsApp.** They read the chat and write the reply, and you see it before it goes out. See [[WhatsApp and iMessage]].
- **Show a Worker your screen.** Click on what you mean, write one line and send it. See [[Show a Worker your screen]].
- **Answer inside the message.** Two buttons or a short form stand between the words of the agent, and a short form has its own **Send**. See [[Answer with a press]].
- **Go to a new Worker with one press.** Press **Task created** in a chat, and you are there. See [[Talk to an agent]].
- **Update everything with one press.** **Update** now also updates your agents, such as Claude Code and Codex, on all your computers. See [[Install it]].
- **Work with fewer keys to learn.** The arrows move, Return does the main thing, and if you type, your words go into the message box. See [[Shortcuts]].
- **See what is new after each update.** A card at the bottom left opens **What has changed**. See [[Install it]].

## 27 December 2026

### Your accounts, your computers

- **Connect an account once, and every agent has it.** Your mail, your calendar, your shop, your code on GitHub: more than 1,700 services. You choose what asks you first. See [[Connections]].
- **Choose how each agent program works.** Claude Code and Codex go ahead by themselves. You can also let them check themselves, or ask you first. See [[Permissions]].
- **Use two accounts of the same AI side by side,** such as two of Claude or two of Codex. You choose which one does the work. See [[Several accounts]].
- **Put your staff on more kinds of Linux.** A current Ubuntu, Debian or Fedora works. See [[More machines]].
- **Work goes on when your main computer is off.** The agents on your other machines can still use your connected accounts. See [[More machines]].

### Your staff does more by itself

- **It learns what you like.** What you liked in one piece of work reaches the next Worker. See [[Self-improving staff]].
- **It notices when something happens.** A small script watches your mail or your shop, uses no tokens to look, and starts the work. See [[Scripts that watch for you]].
- **Pause a schedule with a switch.** Each one has its own in Settings, and **Edit** changes the time. See [[Schedules]].
- **Another agent can check the work.** Let Codex review what Claude made. See [[Reviewers]].
- **A failed test gets repaired.** The Worker repairs it, and the test runs again. See [[Tests that run and get repaired]].
- **One Worker can change several repositories.** See [[One job across several repositories]].

### Less for you to do

- **Answer with a press.** An agent can put choices, pictures and fields right in the chat or in a result. See [[Answer with a press]].
- **Give the page of a Manager its own buttons.** One press starts the work that you ask for again and again. See [[The page of a Manager]].
- **Hear at once what cannot wait.** Urgent messages have a switch of their own. See [[Notifications]].
- **Keep it on your phone.** The browser version fits a phone, opens full screen from the Home Screen, and tells you when something needs you. See [[Android phone]].
- **Speak your messages.** Say it out loud, and it stands in the message box as text. See [[Speak your messages]].
- **Choose the look of your staff,** and how much color you see. You can also order real stickers of them. See [[The look of your staff]].

### After this update

**If your code is on GitHub**, connect it one time. Open **Settings**, then **Skills and connections**, and press **Connect** at GitHub, or **Sign in again** if GitHub is there already. Then every agent on every computer can open your code and push to it.

## 23 December 2026

### What you can do now

- **Your messages wait.** A message that cannot go yet stays saved and goes later, also if you close the page or Regular Staff restarts. See [[Talk to an agent]].
- **Start work later, or again and again.** Ask [[The Boss]] or a [[Managers|Manager]] to schedule it: once, every day, or on chosen days of the week. **Schedules** in Settings shows each one. See [[Schedules]].
- **Change the steps of work that already runs.** Ask The Boss or a Manager to add or remove a stage that the [[Tickets|Ticket]] has not reached. See [[Stages]].
- **Put a Manager away.** Archive one that you do not need now, and restore it later from **Archived** in Settings. You can also delete it. See [[Managers]].
- **Set up more in the app.** Settings now shows [[Your other devices|your devices]], [[Projects and code|GitHub]] and [[Managers to hire]]. If an agent is missing, **Sign in** can install it. See [[AI accounts]].

### After this update

**If you have the [[iPhone|iPhone app]]**, update it in TestFlight. The new Regular Staff does not accept the old app.

**If you open Regular Staff at your own web address**, through a proxy and without Tailscale, it now refuses that address. Open it again only if your proxy asks for a sign-in, because Regular Staff does not ask for one there. Then add your address, without `https://`, inside the `{ }` in the file `config.yaml`. Put a comma between this line and any other line there.

```
"home_name": "panels.example.com"
```

The file is on the computer where Regular Staff runs:

- On a Linux server: `~/.local/share/panels-home/data/config.yaml`
- On a Mac: `~/Library/Application Support/PanelsHome/data/config.yaml`

Then restart that computer.
