---
description: Open your Regular Staff from your phone or another computer.
---
Start something at your desk, and approve it from your phone. Your work is the same on each device, and there is nothing to copy.

Your agents stay where they are, on your Mac or in the cloud. Each other device opens the same Regular Staff.

## Link your devices

Tailscale, a free app, links your devices, at home and away. Sign in to the same account on each one, and it can open your Regular Staff. Use an account of your own, and it opens on your devices only.

## Turn it on

**If your agents work in the cloud,** this is done. Sign in to Tailscale on your other device, and go to the next part.

**If your agents work on your Mac,** turn it on once, in the app on that Mac:

1. Open Settings and choose **Add iPhone**. If you have no iPhone, choose **Add a machine**, then **Continue**. Do this also if your other device will only use a browser.
2. If the app asks you to get Tailscale, install it and sign in.
3. Choose **Turn on sharing**. Regular Staff restarts once.

If your Tailscale account needs two settings for this, MagicDNS and HTTPS certificates, the app tells you and links to them. If you came through **Add a machine** only to turn this on, close that window when it opens again.

## Open it on your device

| Device | What to do |
| --- | --- |
| iPhone | On your computer, open Settings and choose **Add iPhone**. Scan the code with the iPhone's camera. See [[iPhone]]. |
| Another Mac | [[Install it\|Download the app]]. When it asks where Regular Staff should live, choose **I already use Regular Staff on another computer**. It finds your Regular Staff. |
| Android phone | Open the address of your Regular Staff in Chrome, and add it to your Home Screen. It opens at once, full screen, and tells you when something needs you. See [[Android phone]]. |
| Any other computer | Open the address of your Regular Staff in a browser. |

The address looks like `https://your-mac.your-network.ts.net`. In the Mac app that you already use, choose **Change server address** in the menu. The window shows the address next to "Connected to". Then choose **Cancel**. If you have no Mac, look up your server's full name in your Tailscale account, and put `https://` before it.

## If a device cannot reach it

Look at three things:

- The Mac or server with your agents is on. See [[Does my computer have to stay on?]]
- Tailscale is on, there and on your device.
- Both are signed in to the same Tailscale account.

## If you lose a device

1. Remove it from your Tailscale account, on Tailscale's website. This shuts it out.
2. In Regular Staff, open Settings, **Devices**, choose the device, and remove it.

Do both, because while the device is in your Tailscale account, the person who has it can add it again. What the device already saved can still be on it.

## More

Your agents can also work on a second computer: see [[More machines]].
