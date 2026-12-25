---
description: What changed in the latest release of Regular Staff.
---
This page is for you after an update. It says first what you must do, and then what you can do now.

## DATE OF THE RELEASE

### What you must do

**If your code is on GitHub**, sign in to GitHub once more. Open **Settings**, **Connections**, and press **Sign in again** at GitHub. If GitHub is not in the list, press **Connect** for it. The GitHub sign-ins on your computers no longer count. Until you sign in, your agents cannot open your private code or push to GitHub.

### What you can do now

- **Connect your accounts.** Your agents can use your mail, your calendar, your code on GitHub and other services, and you decide what must wait for you. See [[Connections]].
- **Let a script watch.** Ask an agent to watch a connected account. The script looks without tokens, and wakes the agent or starts a Worker when it finds something. See [[Schedules]].
- **Use your accounts on other machines while the home is off.** A machine that you added keeps a copy of your connection logins, which works for seven days at most. Remove a machine that you lose. See [[More machines]].
- **Speak a message.** To set up voice input in the app, add a Groq key in **Settings**, **Connections**. [[Connections]] shows how. A key that was set up before stays.

## 23 December 2026

### What you must do

**If you have the [[iPhone|iPhone app]]**, update it in TestFlight. The new Regular Staff does not accept the old app.

**If you open Regular Staff at your own web address**, through a proxy and without Tailscale, it now refuses that address. Open it again only if your proxy asks for a sign-in, because Regular Staff does not ask for one there. Then add your address, without `https://`, inside the `{ }` in the file `config.yaml`. Put a comma between this line and any other line there.

```
"home_name": "panels.example.com"
```

The file is on the computer where Regular Staff runs:

- On a Linux server: `~/.local/share/panels-home/data/config.yaml`
- On a Mac: `~/Library/Application Support/PanelsHome/data/config.yaml`

Then restart that computer.

### What you can do now

- **Your messages wait.** A message that cannot go yet stays saved and goes later, also if you close the page or Regular Staff restarts. See [[Talk to an agent]].
- **Start work later, or again and again.** Ask [[The Boss]] or a [[Managers|Manager]] to schedule it: once, every day, or on chosen days of the week. **Schedules** in Settings shows each one. See [[Schedules]].
- **Change the steps of work that already runs.** Ask The Boss or a Manager to add or remove a stage that the [[Tickets|Ticket]] has not reached. See [[Stages]].
- **Put a Manager away.** Archive one that you do not need now, and restore it later from **Archived** in Settings. You can also delete it. See [[Managers]].
- **Set up more in the app.** Settings now shows [[Your other devices|your devices]], [[Projects and code|GitHub]] and [[Packages]]. If an agent is missing, **Sign in** can install it. See [[AI accounts]].
