---
description: An agent tries your app on a simulated phone and repairs what it finds.
---
An agent tries your app on a simulated phone, taps through it and repairs what it finds. You get a version that was already used once, with pictures of each screen.

## Ask for it in one sentence

Say you have a recipe app for the iPhone, and people want to keep the recipes they like. Tell your [[Managers|Manager]]:

> Add a screen for favorite recipes. Build it on my Mac, try it in the iPhone simulator, repair what does not work, and show me pictures of each screen.

The simulator is an iPhone in software, made by Apple. It runs your app on the Mac.

## What the agent does

The Manager starts a [[Workers|Worker]] on your Mac, and it goes through the app as you would:

1. It writes the new screen and builds the app.
2. It starts the app in the simulator, opens a recipe and taps the heart.
3. It opens the favorites and takes a picture. The recipe is there, but its long name covers the button to remove it.
4. It repairs the screen, builds the app again and repeats the same taps.
5. It takes new pictures, and now the name and the button both fit.

You did not have to find the covered button, describe it or send a screenshot.

## Say what to try

The agent tries what you ask for. Name the cases that matter to your users:

- **Another phone.** "Try it on the smallest iPhone too."
- **Another look.** "Show me each screen in dark mode and with large text."
- **An empty start.** "Show me the favorites before anyone saved a recipe."
- **A whole path.** "Sign up as a new user, save a recipe, close the app and open it again."

You can ask for a film of it too.

## Look at the result

The change comes to you in [[Review]] with its pictures. Look at them as a user of your app. If the heart is too small, press **Send back** and write "Make the heart larger". The Worker changes it, tries it again and brings you new pictures.

When you like it, press **Approve**. Then try it on your own phone before you release it.

## Android too

For an Android app, ask in the same way: "Try it in the Android emulator." The emulator is Google's Android phone in software. An agent can install your app in it, use it and take pictures.

One Mac can do both. The emulator also runs on Linux, and it is fastest on a computer of your own.

## What your Mac needs

The agent uses the free tools of the companies that make the phones: Xcode from Apple for the iPhone, and Android Studio from Google for Android. Install the one for your app, and the agent works with it.

Only this work has to be on the Mac. Your other Workers can run in the cloud, and everything still comes to you in one place. [[More machines]] shows how to link your Mac.

## Have it for each change

When it goes well, tell your Manager:

> From now on, try each change to the app in the simulator before I see it, and show me the pictures.

The Manager writes it down and asks each new Worker for it. If your app has tests of its own, they can run as a step of the work too: see [[Tests that run and get repaired]].
