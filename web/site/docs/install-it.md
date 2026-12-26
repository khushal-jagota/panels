---
description: On a Mac, download the app and press Set up. You need no terminal.
---
On a Mac, you install Regular Staff with one download. You need no terminal.

[Download for macOS](https://github.com/khushal-jagota/panels/releases/latest/download/Panels-mac-arm64.dmg)

You need a Mac with an Apple chip (M1 or later). That is nearly every model since the end of 2020. All of them can run macOS 15, the version from 2024, or a newer one. If yours is older than that, the update is free. You also need an account with an AI company, such as Claude or ChatGPT. See [[AI accounts]]. Regular Staff is free. You pay your AI company.

Open the file and start Regular Staff. The file name still has the older name, Panels. Press **Set up**.

## Choose where it lives

The app asks where Regular Staff should live. The computer that you choose runs your agents, and they work only while it is awake. See [[Does my computer have to stay on?]]

- **This Mac.** Agents work with the files and apps on your Mac, while it is awake.
- **My server + this Mac.** Agents work day and night on a Linux server that you rent. The app sets it up for you.

## This Mac

Choose **This Mac**. The app downloads about 90 MB more and installs everything itself. This takes about a minute.

## My server and this Mac

If your work must go on at night, choose **My server + this Mac**. You rent a Linux server from any company that offers one, and give the app its address and password. The app installs everything on it from your Mac, and you type no commands.

The server needs:

- Ubuntu 24.04 or Debian 13, on an Intel or AMD processor
- 2 GB of memory and 9 GB of free disk
- no Regular Staff on it yet. A new server is simplest.

1. If your Mac does not have [Tailscale](https://tailscale.com) on, the app asks for it first. Tailscale is a free app that links your own devices privately.
2. Give the server's address and password. Leave the password empty if your Mac already has an SSH key for the server.
3. Your browser opens a Tailscale page, where you confirm the server. It can open a second page, to turn on HTTPS.

## Without a Mac

You can put Regular Staff on a server with the same needs. Run this command on the server, as root or with sudo:

```sh
curl --proto '=https' -fsSL https://raw.githubusercontent.com/khushal-jagota/panels/main/scripts/panels_server_setup.sh | sudo sh
```

It prints a sign-in address. Open it and sign in to Tailscale, or make a free account. At the end, the command prints the address of your Regular Staff. Open that address on a device that uses the same Tailscale account. See [[Your other devices]].

## Your first task

Next, Regular Staff takes you through its own setup. You choose your agents and sign in to your AI company. You choose a model and a look for [[The Boss]]. If you work on code, you can add the Coding [[Packages|package]]. Then you give your first task. [[Your first piece of work]] takes you through it.

## Updates

When there is a new version, the app tells you. The Regular Staff that runs your agents changes only when you press **Update**, and work goes on after it.
