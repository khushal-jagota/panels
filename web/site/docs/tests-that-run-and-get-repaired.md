---
description: Each change is tested and repaired before it reaches you.
---
The change that you look at has already passed your tests. They run as a step of the work, and if one fails, the [[Workers|Worker]] repairs the cause and the tests run again. You spend your time on the change itself: is it what you want?

## Ask for it in one sentence

Say you have a shop, and you want discount codes. Tell your [[Managers|Manager]]:

> Let customers use a discount code when they pay. Run the tests before you show me the change, and repair what fails.

You ask, and the agent does the rest. It finds the command that runs your tests and adds it to the work as a [[Stages|stage]] of its own.

You can also ask when the work has started. The Manager adds the stage to the steps that are still ahead.

## What happens then

1. The Worker builds the discount codes.
2. Regular Staff runs your tests. One fails: with two codes on the same order, the total is wrong.
3. The Worker gets the error, finds the cause and repairs it. It is told to repair the cause, and never to make the test easier.
4. The tests run again, and all pass.
5. The change comes to you in [[Review]].

Regular Staff runs the command itself, so "passed" comes from your tests and not from what an agent says about them.

## You are not needed for the repairs

The tests can run three times, with a repair after the first and the second fail. You do nothing in between.

If a test still fails after that, your Manager takes care of it. It gets the error and decides what to do next: help the Worker, try another way, or ask you if only you can decide. If you gave the work to [[The Boss]], it does this.

## See what was repaired

Open the Worker to see its stages. In the example they are Tests, Repair and Tests 2. The first one is red and keeps the error. Repair says what was wrong and what the Worker changed. Tests 2 shows what the tests said when they passed.

## More than tests

Each check that a command can do works in the same way:

- **A build.** "Build the app before you show me the change, and repair what breaks."
- **The links of a website.** "Check that every link opens, and repair the broken ones."

## Have it in all new work

When it goes well, ask for it one time for all work of that type:

> For every new Coder, run the tests before I see the change, and repair what fails.

The agent shows you the change to the steps and asks for your yes. From then on, each new Coder has it from the start.

You find the stage in Settings, Task types. Open the type and then the stage, and you see the command. Under **After a fail** you choose what a fail does:

| Choice | What happens |
| --- | --- |
| **Repair, then run again** | The Worker repairs the cause, as in the example. |
| **Tell the Manager** | The Manager hears of the first fail and decides. |

## Where to go next

[[Choose what to review]] helps you to pick what you still want to see yourself. [[Ship a change to your code]] shows one change from the first sentence to the merge.
