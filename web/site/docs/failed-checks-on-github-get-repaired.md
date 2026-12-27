---
description: A Worker stays with its change until the checks on GitHub pass.
---
Ask one time, and a [[Workers|Worker]] stays with its change until the checks on GitHub pass. If one fails, the Worker repairs the cause and pushes again. You do not have to go back to GitHub to see if something is red.

## Ask for it in one sentence

Say you have a shop, and you want customers to choose the day of their delivery. Tell your [[Managers|Manager]]:

> Let customers choose a delivery day. Open a pull request, wait for the checks on GitHub, and repair what fails. Merge it when they pass.

A pull request is the change, ready to go into your code. To merge it is to put it in.

## What the checks are

Many projects have checks that GitHub runs each time a change is pushed. They build the app and test it on GitHub's own computers. Many people call this CI, short for continuous integration.

Those computers are not set up like yours, so they find faults that yours does not show.

## What happens then

1. The Worker builds the choice of the day, pushes it and opens the pull request. Then it stops.
2. Regular Staff looks at GitHub about once a minute. This uses no AI, so the wait costs you no [[Costs and limits|tokens]].
3. A check fails. The Worker wakes, hears which one it is, and reads the error: GitHub's computer is in another time zone, and there the delivery is one day early.
4. The Worker repairs how the shop counts the days, and pushes again.
5. The checks run again, and all pass. The Worker wakes and merges the change.

A customer in another country now gets the right day too, and you did nothing in between.

## When another change was first

While the checks run, another change can go into your code. If both changed the same lines, GitHub cannot merge the new one. The Worker wakes for this too. It brings the two together, pushes, and waits for the checks again.

## See the change before it goes in

You choose what happens when everything passes. To look first, say:

> When the checks pass, show me the change before you merge it.

It then comes to you in [[Review]], and GitHub has already tested it.

## When a check hangs

If there is no result after two hours, the Worker wakes and hears which checks are not finished. It can then find out why, or wait again.

## Before and after the push

Your tests can also run before the change leaves the Worker. [[Tests that run and get repaired]] shows how. Use both if you like: the first finds most faults early, and GitHub has the last word.

For the checks on GitHub, connect your account in [[Connections]]. [[Ship a change to your code]] takes one change from the first sentence to the merge.
