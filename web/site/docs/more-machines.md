---
description: Link your computers together, and your agents work across all of them.
---
Link your computers together, and your agents work across all of them: a server in the cloud, the Mac on your desk, the old Mac in a drawer. You see everything in the same app. Regular Staff calls each computer a machine, and each one that you add starts with your [[Connections]] and the permissions that you chose there.

Each one gives your agents something more:

- **Room.** More work runs at the same time than one computer can carry.
- **Another system.** Your agents work in the cloud, and you want an iPhone app. Your Mac can build it.
- **A place of their own.** Agents can work [[Permissions|away from your own files]].

The first machine is your home. It keeps your work and starts each step. This page follows one case: the home is your server in the cloud, and you add your Mac for the iPhone app.

For one task, you do not even need a second machine: it can get [[Cloud computers|its own computer in the cloud]], and give it back at the end.

## What stays the same

Your work, [[Review]] and the record of what was said and done stay on the home. You use the app as before. The Workers for your iPhone app run on your Mac, and their results come to you in the same place as all the others.

## Add the machine

**A Mac.** The app does it for you. If you said yes to "Should agents work on this Mac too?" when you set up the cloud, your Mac is linked already. For another Mac:

1. [[Install it|Download the app]] on it.
2. Choose **I already use Regular Staff on another computer**, and connect to your home.
3. When it asks "Should agents work on this Mac too?", choose **Yes**.

Tailscale links them, with the same account on both. If your home is a Mac, turn on sharing there first: open Settings, Machines, choose **Add a machine**, then **Continue**. See [[Your other devices]].

**A Linux server.** One command links it. This also works for a Mac.

1. Have a current Linux, for example Ubuntu 24.04, Debian 13 or Fedora 44, on an Intel or AMD processor, with Python 3.11.8 or newer, `curl` and Node 22 (22.18.0 or newer). A Mac needs a newer Python than its own, and no Node.
2. On the new machine, sign in to Tailscale with the same account as the home.
3. On the home, open Settings, Machines, choose **Add a machine**, and give it a name.
4. On the new machine, run the command that you get, in the account that will run the agents. Do not use `sudo`. Paste the credential when it asks. The credential is shown only once.
5. Settings also shows one last command, which removes a temporary script. When the join is done, copy it from Settings and run it in the same terminal window.
6. On a Linux server, run `sudo loginctl enable-linger` followed by the name of that account. Then it goes on when you log out, and starts by itself after a restart.

## Set it up

The new machine has your [[Connections]] and permissions from the start, GitHub too. Three things you set up once:

1. **AI account.** Open Settings, Backends, choose the machine, and sign in. See [[AI accounts]].
2. **Code.** Install Git and the GitHub tool `gh`, if they are missing. You do not sign in to GitHub again. See [[Projects and code]].
3. **Tools.** Install what the job needs on the machine. For the iPhone app, that is Xcode.

## Send work to it

New work still goes to the home. To use the other machine:

1. **For new work,** name the machine when you ask: "Build the iPhone screen on my Mac."
2. **For work that already started,** open the menu of the [[Workers|Worker]] and choose **Move machine…**. Its code changes must be on GitHub first. If they are not, ask the Worker to push them.

A moved Worker starts a new conversation, and reads its Brief, results and decisions from the record.

## When the home is away

With your home in the cloud, it is always on, and your Mac can come and go. If your home is a Mac, the next step of the work starts while that Mac is awake. [[Does my computer have to stay on?]] says more.

Say the home is off, or your Mac cannot reach it. An agent on the Mac that already works goes on, and it can still use your connected accounts. It can, for example, push code to GitHub. You see it and answer it in the app when the home is back, and then the next step starts.

The account settings still apply. What must ask you first waits for the home, and so does a file that an agent gives to a service. Keys saved under **Keys** stay on the home.

This works because each machine that you add keeps a copy of your connection logins. The copy works for seven days at most after the machine last reached the home. Some logins end sooner, and then that account waits for the home. In Regular Staff on your computer, Settings, Machines says since when a machine is away and until when its copy can work.

Your logins are on that machine too, so if you lose a machine, remove it. A removed machine deletes its copy when it next reaches the home. A lost one may never do that. Settings, Machines then lists the logins that it has. End each one on the website of its service, then press **Done**. **Done** only takes the list away. It does not end a login.

## When the machine is away

If your Mac sleeps or is off, the work on it waits and goes on when the Mac is back. To move the work somewhere else, wake the Mac first, so that it can hand it over.

To remove a machine, open Settings, Machines, and select it. Move its work first. If it holds work that is nowhere else, such as code that was not pushed, Regular Staff does not remove it, and shows you where that work is.

If the machine is lost or broken, choose **This machine is gone**. Its work then moves to a machine that you pick. What was only on the lost machine does not come back.
