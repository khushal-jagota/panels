---
description: Who can see your work, what leaves your computer, and what reaches us.
---
We do not get your files, because your work stays on your computer. The AI company of each agent gets what that agent reads, and other things go out when an agent sends them or you use something that sends them.

## Where your work is

It is on the computer that you chose as the home of Regular Staff: your Mac, or a Linux server. Your Tickets, chats and files are kept there. You do not make a Regular Staff account, and no server of ours holds your work. If you add [[More machines|a second machine]], it also keeps a copy of your connection logins, so remove a machine that you lose.

## What your agents send

To do a job, an agent sends what it reads to its AI company. It does this on your account and under that company's terms, as when you use the agent without Regular Staff. A [[Schedules|script]] that asks a small agent a question sends that text to Anthropic in the same way. So choose a company and a plan whose terms suit you.

An agent can also use the internet for its work. You choose what it can reach and what it asks you first, and [[Permissions]] shows how. What must never leave your computer, keep where your agents cannot reach it, together with its keys.

## What else leaves

These leave when you use them:

- **Code on GitHub.** What your agents push goes to GitHub.
- **Your connected services.** What an agent sends through [[Connections]] goes to that service.
- **Voice input.** What you record goes to Groq, with your key, to become text.
- **Browser notifications.** They go through the notification service of your browser's maker, encrypted on the way.
- **A package that you publish.** Its text goes to our list, and everyone can read it.

Regular Staff also checks GitHub for updates and downloads them from there.

## What reaches us

Very little. Your home and the Mac app send us no usage reports.

- **When you open the list of packages,** your home asks our list for them. The list is hosted at Cloudflare, which processes your network address.
- **When you publish a package,** we get its text. We also save the network address that sent it, to limit how many packages one sender can publish. We delete it within about a day, and the restore history of our database can hold it for up to 30 days more.
- **When you use the iPhone beta,** Apple gives us crash reports and usage statistics. If you send feedback, we get what you put in it.

Our [privacy page](/privacy) covers the iPhone app, the packages and the website.

## Who can open your home

Your home is not on the public internet. You reach it from your phone or another computer through Tailscale, a private network for your own devices. The devices in that network can open your home, so you choose who can by choosing which devices are in it. If you already share a Tailscale network with other people, make a free account of your own for Regular Staff. [[Your other devices]] says more.

On the home computer itself, whatever runs under your user account can read your work. That includes your agents, and anyone who uses the computer as you. If you share the computer, run Regular Staff under a user account of your own.

## Questions

For help or a privacy question, use GitHub Issues. Our [privacy page](/privacy) has the link. Issues are public, so leave private details out. In the iPhone beta, you can send private details with TestFlight feedback.
