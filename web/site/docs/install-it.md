---
description: Download the app on your Mac and press Set up. Run your agents on your Mac, in the cloud, or both.
---
Download the app on your Mac, press **Set up**, and give your agents the first job. There is nothing to type in a terminal.

[Download for macOS](https://github.com/khushal-jagota/panels/releases/latest/download/Panels-mac-arm64.dmg)

It runs on every Mac with an Apple chip (M1 or later) and macOS 15 or newer. That is nearly every model since the end of 2020, and the update to macOS 15 is free. The file is called Panels.

Regular Staff is free. Your agents use the account that you have with an AI company, such as Claude or ChatGPT. See [[AI accounts]].

## Choose where your agents work

The app asks where Regular Staff should live:

- **This Mac.** Your agents work with the files and apps on your Mac, while it is awake. This is ready in about a minute.
- **My server + this Mac.** Your agents work in the cloud, day and night, also when your laptop is closed. They can work on your Mac too.

You can start with either one. [[Does my computer have to stay on?]] helps you to choose. With both, you can also give a single task [[Cloud computers|its own computer in the cloud]].

## This Mac

Choose **This Mac**. The app downloads about 90 MB more and installs everything itself.

## My server + this Mac

The cloud is a Linux server that you rent, from any company that offers one. You give the app its address and password, and the app sets it up from your Mac. You type no commands. You pay the server company its price, and Regular Staff stays free.

When you rent it, choose a new server with:

- Ubuntu 24.04 or Debian 13, on an Intel or AMD processor
- at least 2 GB of memory and 9 GB of free disk

Then choose **My server + this Mac** in the app:

1. The app connects your Mac and the server through [Tailscale](https://tailscale.com), a free app that links your own devices privately. If it is not on your Mac yet, the app asks for it first.
2. Give the server's address and password. Leave the password empty if your Mac already has an SSH key for the server.
3. Your browser opens a Tailscale page, where you confirm the server. It can open a second page, to turn on HTTPS.

## In the cloud, without a Mac

From Windows, or any other computer, you set up the same server with one command. Run it on the server, as root or with sudo:

```sh
curl --proto '=https' -fsSL https://raw.githubusercontent.com/khushal-jagota/panels/main/scripts/panels_server_setup.sh | sudo sh
```

It prints a sign-in address. Open it and sign in to Tailscale, or make a free account. At the end, the command prints the address of your Regular Staff. Open that address on a device that uses the same Tailscale account. See [[Your other devices]].

## Your first task

Next, Regular Staff takes you through its own setup. You choose your agents and sign in to your AI company. You choose a model and a look for [[The Boss]]. If you work on code, you can add the Coding [[Packages|package]]. Then you give your first task. [[Your first piece of work]] takes you through it.

## Updates

When there is a new version, the app tells you. The Regular Staff that runs your agents changes only when you press **Update**, and work goes on after it.
