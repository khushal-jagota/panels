---
description: Open your Regular Staff from your phone or another computer.
---
Your phone and your other computers do not need their own Regular Staff. They open the one that you have, through a private network of your own devices.

## One home, many screens

Your work and your agents stay on one computer, your home. That is the computer where you set up Regular Staff: your Mac, or a Linux server. Each other device shows you what is there.

So you have nothing to copy. You can start something at your desk and approve it from your phone.

## The private network

Your devices reach home through Tailscale, a free app. Put it on your home and on each other device, and sign in to the same account on all of them. Your home is not on the public internet.

## Turn it on

**If your home is a Linux server** that the [[Install it|Mac app or the setup command]] put there, this is done. Sign in to Tailscale on your other device, and go to the next part.

**If your home is a Mac,** turn it on once, in the app on that Mac:

1. Open Settings and choose **Add iPhone**. If you have no iPhone, choose **Add a machine**, then **Continue**. Do this also if your other device will only use a browser.
2. If the app asks you to get Tailscale, install it and sign in.
3. Choose **Turn on sharing**. Regular Staff restarts once.

If your Tailscale account needs two settings for this, MagicDNS and HTTPS certificates, the app tells you and links to them. If you came through **Add a machine** only to turn this on, close that window when it opens again.

## Open it on your device

| Device | What to do |
| --- | --- |
| iPhone | On your computer, open Settings and choose **Add iPhone**. Scan the code with the iPhone's camera. See [[iPhone]]. |
| Another Mac | [[Install it\|Download the app]]. When it asks where Regular Staff should live, choose **I already use Regular Staff on another computer**. It finds your home. |
| Any other computer | Open your home's address in a browser. |

The address looks like `https://your-mac.your-network.ts.net`. In the Mac app that you already use, choose **Change server address** in the menu. The window shows the address next to "Connected to". Then choose **Cancel**. If you have no Mac, look up your server's full name in your Tailscale account, and put `https://` before it.

## If a device cannot reach home

Look at three things:

- The home computer is awake. See [[Does my computer have to stay on?]]
- Tailscale is on, on the home and on your device.
- Both are signed in to the same Tailscale account.

## If you lose a device

1. Remove it from your Tailscale account, on Tailscale's website. This shuts it out.
2. In Regular Staff, open Settings, **Devices**, choose the device, and remove it.

Do both. Removing it in Regular Staff alone is not a lock: while the device is in your Tailscale account, the person who has it can add it again. What the device already saved can still be on it.

## More

To have agents work on a second computer too, see [[More machines]].
