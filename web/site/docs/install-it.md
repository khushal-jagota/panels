---
description: Download the app, press Set up, and say what you want done.
---
Download the app, press **Set up**, and say what you want done. Your agents start working.

[Download for macOS](https://github.com/regularstaff/regular-staff/releases/latest/download/Panels-mac-arm64.dmg)

The app downloads about 160 MB more and installs everything itself. After the download, this takes about a minute. You sign in with the AI account that you have, such as Claude or ChatGPT, and give [[The Boss]] the first job. [[Your first piece of work]] has ideas. Regular Staff is free.

It runs on every Mac with an Apple chip (M1 or later) and macOS 15 or newer. The file is called Panels.

## On your Mac, in the cloud, or both

The app asks one question, and you pick:

- **This Mac.** Your agents work with your files and apps. It is ready at once.
- **My server + this Mac.** Your agents also work in the cloud, day and night, with your laptop closed.

You can also give a single task [[Cloud computers|its own computer in the cloud]]. [[Does my computer have to stay on?]] says more about the choice.

## Put your staff in the cloud

Rent a Linux server from any company that you like. Choose **My server + this Mac**, and give the app the server's address and password. The app does the rest, and links the server to your Mac with [Tailscale](https://tailscale.com), a free app. You confirm that in your browser, and your agents work day and night.

Choose a new server with a current Linux, for example Ubuntu 24.04 or Debian 13, an Intel or AMD processor, and at least 2 GB of memory and 5 GB of free disk. If your Mac already has an SSH key for it, leave the password empty.

## In the cloud, without a Mac

From Windows, or any other computer, you set up the same server with one command. Run it on the server, as root or with sudo:

```sh
curl --proto '=https' -fsSL https://raw.githubusercontent.com/regularstaff/regular-staff/main/scripts/regular_staff_server_setup.sh | sudo sh
```

It prints a sign-in address. Open it and sign in to Tailscale, or make a free account. At the end, the command prints the address of your Regular Staff. Open that address on a device that uses the same Tailscale account. See [[Your other devices]].

## Updates

When there is a new version, the app tells you. The Regular Staff that runs your agents changes only when you press **Update**, and work goes on after it. The same press updates your agents, such as Claude Code and Codex, on all your computers. A few agents you update yourself.

After an update, a card at the bottom left says **What has changed**. Press it to see what is new. You find the same page later in **Settings**, **Devices**.
