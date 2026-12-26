# Scripts that watch services

An agent can save a small script that looks at a [connected service](connections.md) on a timer. A look uses no tokens. When the script finds something, it wakes its agent or starts a [Ticket](tickets.md). `panels watch guide` shows an agent how to write one.

## Who owns a script

A script belongs to the Manager, The Boss or the Worker that saved it, and a note goes only to that agent. The User sees each script in Settings, Schedules, under its Manager. A script of a Worker shows the title of its Ticket, and it cannot start a Ticket.

A script of a Manager rests while that Manager is settled or archived. A script of a Worker rests while its Ticket is in the backlog, done or archived with its Manager. It goes on while the Manager of the Ticket is settled, as the work of the Worker does. A script goes when its Manager or Ticket is deleted.

The User can turn each script off and on. If the User turned it off, only the User can turn it on again. If its agent turned it off, both can. A new save of a script that exists keeps it off. Capitals and spaces do not make another name. The agent can delete its script at any time, and the User can delete a script that is off. The script and its memory are gone then, and a look that still runs has no effect. An agent must not save a script again that the User turned off, with the same name or another one. The guide tells it so, and no check in the code stops it.

## A script is not in a sandbox

A script is a program of an agent. It runs in its own process with limits of time, memory and output, but it has files and network like the agent itself. It gets no login and no key.

`read` is the part that cannot change a service. It goes through the [permissions](connections.md) of the account in the name of the owner of the script, and it refuses each tool that does not say that it reads, also under "No permissions" and in Dangerous mode. This is a promise of `read`, not of the script.

A script works only with connected accounts, not with a service that has only a saved key.

## From a text to the timer

A saved text runs only after a good test. A test runs the script one time. It does the real write and throws it away, so it finds each refusal that the timer would find. It wakes nobody, starts no Ticket and saves no memory. If the User set a reading tool to "Ask", the card comes in the test, while the agent is there. On the timer no card can appear.

A changed text needs a new test. The old text runs until then. The approval of the User counts for one text, so a changed script asks again. An account has one approved text for each script. After a yes to a new text, the old text cannot read from that account with a tool that asks, until the new text passes its test. The memory of the script stays. If the agent asks first, the script itself also needs a yes [before its first test](conversations.md#the-modes-of-an-agent-program). One card then asks for the script and for its accounts.

## One look

The script gets its memory, reads, can ask a small agent, and returns its new memory. The memory, the note and the Ticket are saved in one write, or none of them is. So a failed look loses nothing, and the same news does not come two times. A look can take two minutes, so a script does a fixed part in each look and keeps the rest in its memory.

- **The last Ticket is still open.** The script starts no second Ticket. The same news goes to its agent at once as a note that names the open Ticket.
- **The home was away.** Each script looks one time after the return. No script runs on another machine.
- **The service asks for a pause.** All scripts on that account wait as long as it says. This is no fault.
- **The script is broken.** If an account is signed out, the agent hears it at once, also when the script catches the fault, because the memory would skip news. For each other fault it hears it after the third failed look in a row. It hears it one time until the script works again. Settings shows the last fault from the first failed look.
- **The home itself has a fault.** The look counts as failed, with words that do not blame the script. The next look waits for its time, also when nothing of this one can be saved.
- **The script changed, stopped or was deleted during the look.** The result does not count.

An update or a move of the home waits for the looks that run, two minutes at most. A look that the home had to cut leaves no trace.

A note, the Brief of a Ticket that a script starts, and the notice of a broken script can hold words from outside. Each one tells the agent to treat them as data.

## The small agent

`ask_agent` asks one question about a text. The small agent has no tools, no settings, no files and no saved chat. The script always names the model and the reasoning. Only Claude can do this now, because the other agent programs have no mode without tools. It runs on the computer of the home, with the login that Claude has there.

## Reads by scripts

Settings and `panels watch list` show the most reads for each service in a minute and in an hour. The home calculates them from the timers and the largest look of each script that is on. [Chart scripts](measures.md) are not in it.

## The code

- `server/watches/`: `data.ts` keeps the scripts and decides what a look changes, `look.ts` runs one look, `runner.ts` holds the timer and the tests, and `helpers.ts` is what the script can call.
- `server/script_runner/`: runs one script in its own process. The chart scripts use it too.
- `server/small_agent/`: one question to an agent with no tools.
