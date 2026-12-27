---
description: Say one time what you wait for, and the work starts soon after it happens.
---
Say one time what you wait for, such as a fault report in your mail or a large order in your shop. When it happens, the work starts by itself, and you do not have to keep looking.

## Say what to watch

Say a customer writes to you that your app does not open any more. You want someone on it soon. Tell [[The Boss]] or a [[Managers|Manager]]:

> Watch my mail. When a customer reports a fault in the app, start a Worker that finds the cause. Show me the cause before you change anything.

Say two things: what to look for, and what must happen then. The agent writes a small script for it, tests it and turns it on. You write no code.

A script can watch the accounts that you connected in [[Connections]]. Some other things to ask for:

- **A large order.** "When an order over 500 euros comes in, write a thank-you mail and show it to me."
- **A mail from the bank.** "When the bank writes that a payment failed, tell me at once."
- **A bad review of your shop.** "When a review has fewer than three stars, draft an answer for me."

## When a check uses AI

The script checks your mail every few minutes. It can skip messages it has already seen. A check that makes no model call uses no [[Costs and limits|tokens]].

Sometimes a new mail needs judgment. Then the script asks a small, quick AI one question: "Does this mail report a fault in the app?" This uses few tokens. The small AI is always Claude, with your Claude sign-in.

The script remembers what it has seen, so the same mail does not start the work two times.

## When it finds something

The customer's mail arrives, and the answer is yes. A new [[Workers|Worker]] starts to look for the cause. You find the cause in [[Review]], as you asked.

If a second report comes before that Worker is done, the script starts no second one. It tells the agent that saved it, which can see if both reports have the same cause.

A script can also wake the Manager each time and start nothing itself. This is good when someone must decide first: "When a customer asks for their money back, look at the order and tell me what you suggest."

## See what your scripts do

Open **Settings**, then **Schedules**. Each script has the tag **Script** and stands under its Manager or The Boss. You see which account it watches, how often it looks, when it last looked, and when it last started or woke someone.

If a check asks a model for help, the row shows the calls, the model and the estimated list price when available. The model uses the home Claude account. A check can use tokens even if it finds nothing new. The price excludes work that the check starts.

- **Change the time.** Select **Edit** to change the time or the minutes between checks.
- **Change the check.** Tell the agent that saved it: "Watch for questions about prices too."
- **Stop it.** Turn off its switch. Only you can turn it on again.
- **Delete it.** Turn it off, then press **Delete…**.

If a script stops working, for example because your mail is signed out, its agent is told, and **Schedules** shows the reason.

## Choose when it checks

A script is part of a [[Schedules|schedule]]. It can run at a set time or every few minutes. It can stop after one finding, such as the end of a release.

A Manager can also check its own Workers. For example, it can look for a Worker that has waited an hour and missed a reply. The script can send the evidence to the Manager once and stay quiet until something changes.

Scripts run where your Regular Staff lives, on your Mac or in the cloud. [[Does my computer have to stay on?]] shows how they can look day and night. After a time when it was off, each script looks when it is back, and goes on from where it stopped.
