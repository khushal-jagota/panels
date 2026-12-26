---
description: Let your staff find the bugs, and check the cause before anyone changes your code.
---
An AI told you "fixed", and the bug came back. This often happens when it changed the code before it knew why the bug happened. A fix for a guess can hide the bug and leave it there.

So ask for the cause first. You can check a cause against what you saw, even if you cannot read code.

Use this guide when something is broken and you do not know why. If you already know why, ask for the change, as in [[Ship a change to your code]]. That page also shows how to add the Coding package, which you need here.

## Let your staff find the bugs

You do not have to see a bug first. Your users write about them, and your error reports count them. [[Connections|Connect]] your mail and the service that collects your errors, such as Sentry, and tell your [[Managers|Manager]]:

> Every morning, read the new mail from users and the new errors. Tell me which bugs are behind them, the worst first, and how many people each one hurts. Find the cause of the worst one and show it to me.

The Manager puts reports together that have the same cause, so ten angry mails can be one bug. For each bug that you want repaired, the steps below are the same, and the Manager can begin at step 1 without you. Later you can say: "Repair the small ones yourself, and show me only what users will see."

## 1. Say what you saw

Write to your Coding [[Managers|Manager]]. Say what you did, what you saw and what you expected. Add a screenshot if you have one. Then ask to see the cause and the fix before anything changes.

> When I save my profile on my phone, the app says "Saved", but my old name is still there after I open it again. It should keep the new name. On my laptop it works. Find out why. Show me the cause, then the fix, and change nothing before I approve the fix.

Say when it happens and when it does not, if you know. "On my laptop it works" tells a lot.

## 2. Let it look

The Manager starts a Debugger. This is a [[Workers|Worker]] that finds causes and plans fixes. It is told not to change your code.

It can ask you for a fact that only you have, such as which phone you use. Its questions come to [[Review]].

## 3. Check the cause

The cause comes to you as a card, at the stage called Root Cause. Hold it against everything that you saw:

- Does it explain what went wrong?
- Does it explain when the bug does **not** happen? In the example, it must say why your laptop is fine.

If it explains all of it, press **Approve**. If not, say what it misses and press **Send back**: "This does not say why it works on my laptop."

## If the Debugger is not sure

Some bugs do not give up their cause at once. The Debugger then lists the possible causes, says how sure it is of each, and names the next check that can decide between them.

That check can be something that only you can do, such as trying the same steps on a second phone. Do it, and tell the Debugger what you saw.

## 4. Approve the fix

The next card is the Proposed Fix. It is the smallest complete change that removes the cause, with the way to prove that it works. Ideas for other improvements do not belong in it.

When you approve it, the Debugger starts a Coder, the type of Worker that builds one change. You do not have to explain the bug again, because the Debugger passes on the cause, the fix and the way to prove it.

## 5. Try it yourself

When the change is in your code, try your own steps again. Your users have the fix only after you release.

If you do not know how to try it before a release, ask the Manager. If the bug is still there, tell the Manager what you did and what you saw this time.
