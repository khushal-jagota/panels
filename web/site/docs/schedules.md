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

A reminder can wake the Manager with a note. For a job that depends on what happened, ask for a check first.

> On Fridays, if there are new bug reports, start work on the worst one.

A [[Scripts that watch for you|script]] can read the reports and ask a small AI which needs attention. If there are no new reports, the Manager stays asleep.

## Each run starts from what you asked

The job is saved when the agent sets the schedule, and each run starts from it. So say at the start:

- what you want back
- what you want to [[Reviewers|review]]
- what it must not change

If the result is not what you meant, tell the agent that set the schedule. It can change the saved job for the runs that come.

## See your schedules

Open **Settings**, then **Schedules**. Under each Manager or The Boss you see notes, Worker starts, scripts and chart updates. Each shows when it runs and how the last run went. Open **Details** for more information, such as why a check failed.

Use the switch to pause future runs. The last result stays visible. Only you can turn it back on. **Edit** changes the time in the saved time zone or the minutes between checks. A time change leaves the switch as it was.

For a one-time reminder or Worker start, **Edit** also changes the date. If the time passed while the switch was off, set a new date and time before you turn it on. Otherwise, the run is skipped.

For a different job or different weekdays, tell the Manager or The Boss that set it. Edit chart sources in Measures.

## Let it go on without you

In the example, the Worker fixes the broken links and shows you the changes in [[Review]]. When you trust the work, tell the Manager: "Check the link fixes yourself, and tell me only if something is strange." Then the job runs each Monday, and you do nothing.

A direct Worker start needs the last Worker to be finished. If a card from last Monday still waits for you, or you saved that work for later, the schedule skips this Monday and says why.

## When you do not know the time

A schedule starts at a time that you name. To start work when something happens, such as a fault report in your mail, let a script look for it. See [[Scripts that watch for you]].

## At night and while you are away

Run your agents [[Does my computer have to stay on?|in the cloud]], and each schedule starts on time, day and night. On your Mac, a schedule starts while the Mac is awake. If it was asleep or off, the schedule makes up only the latest missed run when it is back. After two weeks away, your Monday job runs one time, not two.

## Details

- **Time zone.** Each schedule follows the clock of one time zone, also when the clocks change for summer. Say yours if you travel.
- **Every month.** Ask for a weekly note, and let the Manager check the date. A schedule itself repeats by day or by weekday, and not by month.
- **A failed run.** The Manager or The Boss that set the schedule gets a notice with the reason. Settings shows the reason too.
- **One-time schedules.** After a successful reminder or Worker start, the schedule leaves the list. A script that finishes shows **Done**. After three failed attempts, a one-time check stops. Its agent gets a notice. To try again, use **Edit** to set a new date and time, then turn the switch on.
