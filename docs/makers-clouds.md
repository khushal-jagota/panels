# Workers in the cloud of a maker

A Ticket can run on the computers of the company that makes its agent, with the plan of the person. This is not a [cloud computer](cloud-computers.md), which Regular Staff rents and looks after.

The Ticket, its checkout and its files stay on the home or on the machine of the Ticket. Only the agent works in the cloud. The cloud opens no connection to the home. Each answer of the Worker can end with a list of requests. The machine runs them, and sends the results back as the next message.

## Codex Cloud

Choose **Codex Cloud** as the agent of a Ticket, or `"employee_backend": "codex_cloud"` in `panels ticket create`. It needs three things:

- Codex 0.180.0 or later on the machine of the Ticket, signed in with ChatGPT. Codex Cloud has no sign-in of its own, and it always uses the first account of Codex.
- The connection of ChatGPT to GitHub, with access to the project. A private project works without a saved environment. Without a project on GitHub, the Worker has no code. It can still use each command of Regular Staff, also `file put`.
- For `code take` and pull requests, the GitHub account of the project in Regular Staff.

## What is different for a person

- The chat shows what the Worker says at the end of each cloud turn, and each command as a step. The work inside the cloud does not show.
- If a turn changed nothing, the Worker is asked one time to use its commands or to say that it has nothing to do.
- Small models miss steps more often there, for example they answer you only in the folded words of the chat.
- The Worker can ask a question only at the end of a turn. A message to a working Worker waits until its requests are done.
- Model and effort stay as they are at the start. Restart the Worker to change them.
- The Worker starts from the default branch of the project. If the Ticket has a starting branch, the Worker gets it first.
- Files go as text, at most 200 KB for all results of one message. Pictures and other files do not go in or out.
- The Worker can push with the link between the maker and GitHub. Regular Staff does not ask there, because it does not see that push.

## How it works

`server/drivers/makers_cloud/` holds what all makers share. The machine starts its `program.ts` in place of an agent, one for each conversation, and speaks ACP to it. A driver such as `server/drivers/codex_cloud/` adds a `maker.ts`, which starts a task, sends a message, reads its answer and stops a turn.

**The record.** The private folder of the conversation has the ID of the task, the open message, its answer and the result of each request. The program saves it before and after each effect. New words of the User are saved first, so they also stay after a Stop. The newest program holds the record. An older one cannot save, so it cannot send.

**A start** is a short hello with no work. If nobody knows if a start made a task, the program tries one more time. A task that got lost has no work, and the program listens only to the task in its record.

**Messages** have a number. If the answer was lost, for example in a restart, the program sends the same message again with its number, and the Worker gives its answer again. An answer is saved before its first request runs. After a restart, the saved answer counts, and no second one. While a turn runs, Codex refuses a message, and the program tries again each 10 seconds.

**A turn that changed nothing** gets one more message, `NOTHING_CHANGED` in `rules.ts`: a Worker can write its answer only in the chat, where no message goes out, or stop because it finds no `panels` program. The record keeps what the turn changed and that the message was made, so a restart does not send it two times.

**Requests** come from one table, in `requests/table.ts`. The program splits the line itself and uses no shell. A `panels` command has the rights of its Ticket. Each write has an ID, so the home does it one time (see [Executor](executor.md)). A write has a result only after its receipt ended. Until then, the program asks the machine code again each 5 seconds, also after a restart. If the receipt is uncertain, the result is "not known". A Stop ends that wait and the running `panels` command. A request of a stopped turn, or of an earlier Stage, does not run. The next message tells the Worker what ran, what did not run, and what is not known.

**Code.** The Worker pushes a branch and asks for `code take BRANCH`. That moves the checkout forward and never merges. `code pull-request open` and `code pull-request merge` use `gh`. A merge takes one exact commit: the one of `--head COMMIT`, or else the one that the branch held just before. If the branch moved, nothing is merged, and the Worker reads which commit it holds now. The result names the merged commit. A merge into the default branch of the project is always refused: the Manager does it.
