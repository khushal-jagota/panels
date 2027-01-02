---
description: Take one change from a sentence to merged code, with two decisions from you.
---
Say what you want in a few sentences, and get back a finished change. It comes to you twice, when your word does the most: once as What Changes, which says what will be different, and once as the Implementation, the finished change. In this guide you take one real change from a sentence to merged code.

Choose a change that you can describe in a few sentences and check yourself. As an example, we add a button that copies the link of a page.

## Before you start

You need three things. If you chose the first two in the setup, you have them already.

1. **The Coding Manager.** Open Settings → Managers to hire and hire Coding. You get a [[Managers|Manager]] that knows how to plan, build and check code. It first asks you what the product is, where the code is, and what must always wait for you.
2. **GitHub.** Open Settings, Skills and connections, find GitHub and press **Connect**. With GitHub [[Connections|connected]], your agents can push the change and open the pull request.
3. **Your code.** Open Settings, Projects, press **Add repositories** and pick it from the list. Each one that you choose becomes a [[Projects and code|project]].

## 1. Ask for the change

Open the Manager and write what you want in your own words. Say what must be true at the end, why you want it, and what must stay as it is.

> Add a button that copies the link of a page. People ask us how to share a page, and they do not find the link. It must work on a phone. Do not change the menu. Show me What Changes, and show me the Implementation before you merge it.

You did not say how to build it. The [[Workers|Worker]] reads the code and can find a better way than the one that you had in mind. If something is not clear, the Manager asks you.

The last sentence says what you want to see, and the Manager brings you those two. It starts a Coder, the type of Worker that builds one change.

## 2. Read What Changes

The first card in [[Review]] is the stage What Changes. The Worker looked at your code, and says in a few plain sentences what will be different when it is done. For something that people see, it can show you a picture or a page. It is not a list of technical steps.

Ask yourself two things. Is this what I meant? Is there something in it that I did not ask for?

If it is right, press **Approve**. If you want it another way, write one sentence in the note and press **Send back**.

## 3. Let it build

Now you do nothing. The Worker changes its own copy of your code, on its own branch, so the files that you have open stay as they are. It runs the checks of your project. You can close the app and do something else.

## 4. Look at the result

The next card is the finished change. The stage is called Implementation. Look for four things:

- **What is true now** that was not true before.
- **The important choices** that the Worker made.
- **How it was checked.** If people can see the change, there are pictures.
- **What was not checked.** The Worker must say this too.

If something is not clear, open the Worker and ask it. If the result is wrong, send it back. Say what you saw and what you expected: "On my phone the button is behind the menu. I expected it next to the title." The Worker repairs it and shows you the new result.

## 5. Say yes, and it is merged

Nothing is in your main code yet. When you approve, the Worker starts the last stage, Consequences. It brings the change in the way that your project does it. Usually that is a pull request, which it merges when the required checks pass.

The Worker does not release the change to the people who use your product. That is your decision. If a merge starts a release in your project, the Worker is told to ask you first. [[Does it release things without asking me?]] says more.

## The next change

When this goes well, [[Choose what to review]] shows how to look less often. [[Run many Workers at once]] shows how to give out several changes at the same time.
