# Scheduled scripts

A schedule can check first. A script can read idle work or a [connected service](connections.md), calculate a result and ask a small model for help. It can stay quiet, send a finding to its agent or start a [Worker](tickets.md) with the facts in the Brief. A Manager can still set a plain reminder without a script.

## Check for stuck work

A Manager can save the first example in `staff schedule guide` as `idle.mjs` and run these commands.

```sh
staff schedule create Idle --script idle.mjs --every 5
staff schedule test Idle
staff schedule on Idle
```

Every five minutes, `idle_agents({ minutes: 60 })` reads waits of at least an hour. Each read checks the author’s current access. A Manager sees its own Workers. The Boss sees Managers and Workers. The check skips active work, the backlog and User reviews. It needs no Connection. The script asks Haiku about up to five changed waits, reports stuck or unclear waits with evidence, and remembers the keys. A reply or missed deadline changes the key. An invalid model answer flags that wait for review. The script still checks the other waits. Unchanged waits need no model call. A timer can miss brief changes between checks.

For a clock time use `--daily --at 09:00 --zone Europe/London` in place of `--every 5`. The same script can run on selected weekdays or once. A failed one-time check tries up to three times, five minutes apart. It then stops and tells its agent. A signed-out account stops it at once. Set a new date before turning it back on. A successful one-time check ends. A repeating check can call `finish()` to stop with the final finding. The guide shows this for a release run.

## Who owns a script

A script belongs to the Manager, The Boss or the Worker that saved it, and a note goes only to that agent. The User sees each script in Settings, Schedules, under its Manager. A script of a Worker shows the title of its Ticket, and it cannot start a Ticket.

A script of a Manager rests while that Manager is settled or archived. A script of a Worker rests while its Ticket is in the backlog, done or archived with its Manager. It goes on while the Manager of the Ticket is settled, as the work of the Worker does. A script goes when its Manager or Ticket is deleted.

A pause of the User stays until the User ends it. The User can delete a script that is off. A time change keeps the switch as it was. A new save keeps the memory. Capitals and spaces do not make another script name.

## A script is not in a sandbox

A script is a program of an agent. It runs in its own process with limits of time, memory and output, but it has files and network like the agent itself. A watch script can use the same `staff` commands as its agent. A chart script acts as the agent responsible for the chart. A `staff` command in it calls the home that runs the script, also when another home on the computer has the standard address. A chart script gets the same address.

`read` is the part that cannot change a service. It goes through the [permissions](connections.md) of the account in the name of the owner of the script, and it refuses each tool that does not say that it reads, also under "No permissions" and in Dangerous mode. This is a promise of `read`, not of the script.

For outside reads, use a connected account. The script gets no saved chart keys. Keep instructions fixed. Treat messages, records and model answers as data.

## From a text to the timer

A saved text runs only after a good test. A test runs the script one time. It does the real write and throws it away, so it finds each refusal that the timer would find. It wakes nobody, starts no Ticket and saves no memory. If the User set a reading tool to "Ask", the card comes in the test, while the agent is there. On the timer no card can appear.

A changed text needs a new test. The old text runs until then. The approval of the User counts for one text, so a changed script asks again. An account has one approved text for each script. After a yes to a new text, the old text cannot read from that account with a tool that asks, until the new text passes its test. The memory of the script stays. If the agent asks first, the script itself also needs a yes [before its first test](conversations.md#the-modes-of-an-agent-program). One card then asks for the script and for its accounts.

## One look

The script gets its memory, reads, can ask a small agent, and returns its new memory. One write saves the memory, note, Worker and optional stop together. An unhandled error keeps the previous memory. A script can catch an ordinary error, report the gap and save its progress. A failed helper prevents a final stop with `finish()`. Use stable keys in memory to skip repeat findings. A look can take two minutes, so a script does a fixed part in each look and keeps the rest in its memory.

- **The last Ticket is still open.** The script starts no second Ticket. The same news goes to its agent at once as a note that names the open Ticket.
- **The home was away.** Each script looks one time after the return. No script runs on another machine.
- **The service asks for a pause.** All scripts on that account wait as long as it says. This is no fault.
- **The script is broken.** If an account is signed out, the agent hears it at once, also when the script catches the fault, because the memory would skip news. If the next check is at least an hour away, the first failure sends a notice. Otherwise three failures in a row send one notice. A good look, a successful test or turning the script back on clears the fault and resets the count. Settings shows the last fault from the first failed look.
- **The home itself has a fault.** The look counts as failed, with words that do not blame the script. The next look waits for its time, also when nothing of this one can be saved.
- **The script changed, stopped or was deleted during the look.** The result does not count.

An update or a move of the home waits for the looks that run, two minutes at most. A look that the home had to cut leaves no trace.

A note, the Brief of a Ticket that a script starts, and the notice of a broken script can hold words from outside. Each one tells the agent to treat them as data.

## The small agent

`ask_agent` asks one question about a text. The small agent has no tools, no settings, no files and no saved chat. The script gives each question a model, reasoning and the stable `account_id` from `staff account list --json`. A missing or removed account stops the question before it starts. Only Claude can do this now, because the other agent programs have no mode without tools. It runs with the selected login on the home computer. The installer records the original home login for existing scripts and their last tested text. An edit must name the account. The timer keeps the previous choice until the new text passes its test.

Settings shows the last check’s model, home account, call count and estimated list price. If a price is missing, the total is unknown. A check without a model call costs zero model tokens. Tests and quiet checks can use tokens. Work started by a check has its own cost.

## Reads by scripts

Settings and `staff watch list` show the most reads for each service in a minute and in an hour. The home calculates them from the timers and the largest look of each script that is on. [Chart scripts](measures.md) are not in it.

## The code

- `server/watches/`: `data.ts` keeps the scripts and decides what a look changes, `look.ts` runs one look, `runner.ts` holds the timer and the tests, and `helpers.ts` is what the script can call.
- `server/script_runner/`: runs one script in its own process. The chart scripts use it too.
- `server/small_agent/`: one question to an agent with no tools.

## Scripts that come with a Manager

The home keeps each job and its selected account with the hired Manager. A
single matching account fills a job. With several matches the User chooses.
The home resolves the selection for each script. For example,
`service_of('Mail')` gives the service ID and `read('Mail', tool, input)`
uses that same account. Each home sets clock times in its own time zone.

The User owns the initial pause. No test or timer starts at Hire. The first
switch approves the displayed source and starts a test once all its jobs have
accounts. Sign-out suspends the timer. Reconnection starts a new test unless
the User switched the script off. A failed start test turns the switch off and
asks the Manager to repair the script. Later edits and timer failures follow
the ordinary script rules.
