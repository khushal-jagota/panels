---
description: Who can see your work, what leaves your computer, and what reaches us.
---
Your work stays with you, on your Mac or on your own server in the cloud. We do not get it. Your agents use your own AI account, and send that company what they read, as they do in any other app.

## Where your work is

It is where you chose to run Regular Staff: on your Mac, or on the server that you rent in the cloud. Your Tickets, chats and files are kept there. You do not make a Regular Staff account, and no server of ours holds your work. If you add [[More machines|a second machine]], it also keeps a copy of your connection logins, so remove a machine that you lose.

## What your agents send

To do a job, an agent sends what it reads to its AI company. It does this on your account and under that company's terms, as when you use the agent without Regular Staff. A [[Schedules|script]] that asks a small agent a question sends that text to Anthropic in the same way. So choose a company and a plan whose terms suit you.

An agent can also use the internet for its work. You choose what it can reach and what it asks you first, and [[Permissions]] shows how. What you want to keep to yourself, together with its keys, put where your agents do not work.

## What else leaves

These leave when you use them:

- **Code on GitHub.** What your agents push goes to GitHub.
- **Your connected services.** What an agent sends through [[Connections]] goes to that service.
- **Voice input.** What you record goes to Groq, with your key, to become text.
- **Browser notifications.** They go through the notification service of your browser's maker, encrypted on the way.
- **A package that you publish.** Its text goes to our list, and everyone can read it.

Regular Staff also checks GitHub for updates and downloads them from there.

## What reaches us

Very little. Regular Staff and the Mac app send us no usage reports.

- **When you open the list of packages,** your Regular Staff asks our list for them. The list is hosted at Cloudflare, which processes your network address.
- **When you publish a package,** we get its text. We also save the network address that sent it, to limit how many packages one sender can publish. We delete it within about a day, and the restore history of our database can hold it for up to 30 days more.
- **When you get iPhone notifications,** and your Regular Staff has no Apple key of its own, they go through our push service at Cloudflare and then through Apple. We cannot read their words. We see which phone gets one, when, its size and if it is urgent, and the numbers on the Lock Screen card. We keep no notifications.
- **When you use the iPhone beta,** Apple gives us crash reports and usage statistics. If you send feedback, we get what you put in it.

Our [privacy page](/privacy) covers the iPhone app, its notifications, the packages and the website.

## Who can open it

You, from your own devices. Tailscale links them to your Regular Staff, and [[Your other devices]] shows how you choose them.

If you share the computer itself with other people, run Regular Staff under a user account of your own. What runs under the same account can read your work, as your agents do.

## Questions

For help or a privacy question, use GitHub Issues. Our [privacy page](/privacy) has the link. Issues are public, so leave private details out. In the iPhone beta, you can send private details with TestFlight feedback.
