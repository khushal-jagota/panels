---
description: Ask one time, say when, and the job starts without you.
---
Some jobs come back: a check each Monday, a summary each Friday, one reminder next month. Ask for such a job one time, say when, and you do not have to remember it again.

## Ask one time

Tell [[The Boss]] or a [[Managers|Manager]] what you want and when. For example:

> Every Monday at 9, look for broken links on my website and fix them. Show me the changes before they go in.

The agent sets a schedule. A schedule can run one time, every day or on the weekdays that you choose, at the times that you name.

## What happens at the time

A new [[Workers|Worker]] starts the job. In the example, a new Worker looks for broken links each Monday at 9.

Sometimes there is a check to make first: "On Fridays, if there are new bug reports, start on the worst one." For this, the schedule can send the Manager or The Boss a note instead. It reads the note, checks, and decides what to do. The app calls this a **Manager wake**.

## An unfinished Worker stops the next run

A scheduled Worker waits for you like each other Worker. In the example, it finds the broken links, fixes them and shows you the changes. The card waits in [[Review]].

If you have not answered it by next Monday, no new Worker starts. The schedule says **Skipped. The last Worker is not finished.** This also applies when the Worker waits for something else, or is in the backlog.

So answer the card, or ask to review less. You can tell the Manager: "Check the link fixes yourself, and tell me only if something is strange."

## Each run starts from what you asked

The job is saved when the agent sets the schedule. Next Monday's Worker does not remember your chat about it, so say at the start:

- what you want back
- what you want to [[Reviewers|review]]
- what it must not change

If the result is not what you meant, tell the agent that set the schedule. It can change the saved job for the runs that come.

## See your schedules

Agents can set schedules too, and you see all of them in Settings, Schedules. Each one shows when it runs next and how the last run went.

You cannot change a schedule on that page. To change or stop one, tell the Manager or The Boss that set it. To see the whole saved job, ask it to show you. A script has its own switch there.

## Let a script watch for you

Some things you want to hear about soon after they happen. A schedule can have an agent look at set times, but each look uses [[Costs and limits|tokens]], also when nothing is new. A script makes that look without AI, and calls an agent only when it finds something.

Say you want to act fast on fault reports from your customers. Tell The Boss or a Manager:

> Watch my mail. When a customer reports a fault in the app, start a Worker that looks into it.

The agent writes the script, tests it and turns it on. The script runs on a timer. When it finds something, it wakes the agent that saved it, or starts a Worker. It works with accounts that you connected in [[Connections]], not with a key saved under **Keys**.

Through the connection, a script can only read, and it follows the settings of the account. It is still a program that an agent wrote, with the same reach on the computer as that agent. See [[Permissions]].

A look costs no tokens. The script uses them when it asks a small agent a question, for example "Is this mail about a fault?". That is always Claude, with your Claude sign-in. The agent that it wakes and the Worker that it starts use tokens as usual.

## See and stop a script

In Regular Staff on your computer, open Settings, Schedules. A script has the tag **Script** and stands under its Manager or The Boss. A script of a Worker shows the title of that Worker. **Reads by scripts**, below, shows the most that your scripts read from each service in a minute and in an hour.

To stop a script, turn off its switch. Only you can turn it on again. To change what it looks for, tell the agent that saved it. A script also rests while its Manager is archived, or its Worker is in the backlog or done.

If a script breaks, Settings says why, and its agent is told. Scripts run on your home only. After the home was off, each one looks one time.

## Keep the computer awake

The computer with your agents must be awake at the time of the run. If it was asleep or off, the schedule makes up only the latest missed run when the computer is back. After two weeks away, your Monday job runs one time, not two. [[Does my computer have to stay on?]] says how to keep it awake.

## Details

- **Time zone.** Each schedule follows the clock of one time zone, also when the clocks change for summer. Say yours if you travel.
- **Other repeats.** There is no repeat by month. For a monthly job, ask for a weekly note, and let the Manager check the date.
- **A failed run.** The Manager or The Boss that set the schedule gets a notice with the reason. Settings shows the reason too.
- **One-time schedules.** After it runs, it leaves the list.
