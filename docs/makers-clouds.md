# Workers in the cloud of a maker

A Ticket can run on the computers of the company that makes its agent, with the plan of the person. This is not a [cloud computer](cloud-computers.md), which Regular Staff rents and looks after.

The Ticket, its checkout and its files stay on the home or on the machine of the Ticket. Only the agent works in the cloud. The cloud opens no connection to the home. Each answer of the Worker can end with a list of requests. The machine runs them, and sends the results back as the next message.

Both programs can only run Workers. For The Boss, a Manager or an agent Reviewer, choose another program. If a home has an earlier choice saved, it stays readable. Change that choice before starting the agent.

Choose the Claude or Codex account with the model. Add and rename accounts under Claude or Codex. Both menus use the same names. The launcher opens the chosen login folder on the machine of the Worker. If that login is missing, the Worker cannot start. A saved session keeps its account.

## Claude's cloud

Choose **Claude's cloud** as the agent of a Ticket, or `"employee_backend": "claude_cloud"` in `staff ticket create`. It needs:

- Claude Code 2.1.354 or later on the machine of the Ticket, signed in with a Claude plan.
- A Project with a repository on GitHub, and its GitHub account in Regular Staff.
- Access of Claude to GitHub, from claude.ai/code. If you use the Claude GitHub App for chosen projects only, give it access to the project and to `regular-staff-answers`.

A Ticket that you give to Claude's cloud starts at once. It uses your Claude plan. Regular Staff makes two things by itself:

- In your Claude account, one scheduled task for each project and model. It is switched off, has no connectors, and never starts by itself. You can delete it on claude.ai/code/routines. The next start makes a new one.
- On your GitHub account, the private project `regular-staff-answers`. **Each cloud Worker can read the answers of all your cloud Workers there.** Use Claude's cloud only for projects where that is acceptable. If you make this project public, nothing goes out any more.

## Codex Cloud

Choose **Codex Cloud** as the agent of a Ticket, or `"employee_backend": "codex_cloud"` in `staff ticket create`. It needs three things:

- Codex 0.180.0 or later on the machine of the Ticket, signed in with ChatGPT. Codex Cloud uses the chosen Codex sign-in.
- The connection of ChatGPT to GitHub, with access to the project. A private project works without a saved environment. Without a project on GitHub, the Worker has no code. It can still use each command of Regular Staff, also `file put`.
- For `code take` and pull requests, the GitHub account of the project in Regular Staff.

## What is different for a person

- The chat shows what the Worker says at the end of each cloud turn, and each command as a step. The work inside the cloud does not show.
- If a turn changed nothing, the Worker is asked one time to use its commands or to say that it has nothing to do.
- Small models miss steps more often there, for example they answer you only in the folded words of the chat.
- The Worker can ask a question only at the end of a turn. A message to a working Worker waits until its requests are done.
- Model and effort stay as they are at the start. Restart the Worker to change them. With Claude, you choose only the model.
- Stop with Claude stops the effects and not the work. The open requests do not run, but Claude works until its turn ends. The next message waits for that.
- An answer of Claude can take up to 3 minutes more to arrive in a turn of more than 10 minutes. After each 30 minutes, the chat shows the link to the session, and the program asks for the answer. It takes a late answer.
- The Worker starts from the default branch of the project. If the Ticket has a starting branch, the Worker gets it first.
- A new first part of a file replaces all old parts. Add each next part in order.
- The Worker can push with the link between the maker and GitHub. Regular Staff does not ask there, because it does not see that push.
- Text results share 200 KB per message. Files travel separately. Both clouds can send and receive pictures, HTML pages, movies and other files.

## Files in both clouds

**Other cloud Workers can read files in the private GitHub project `regular-staff-answers`.** Regular Staff uses the connected GitHub account to create that project if it is missing. Give the cloud access to it. Files never need to go into the work project. The home checks that the answers project is private before each transfer.

- To read a file, ask for `file get /files/...`. Small text comes in the next message. For other files the reply gives Git commands to fetch the file. Add `--download` to get an exact copy of any file.
- To send a file, ask for `file upload NAME`. Follow the instructions to push the file in numbered parts to its own branch. Ask for `file receive ID COMMIT` with the commit that Git printed. Wait for confirmation that the machine saved the file.
- In a proposal use `![Title](artifacts/NAME)`. For a message add `--file artifacts/NAME` for each attachment. Short text can still use `file put` and `file add`.

The receiver checks the commit before it joins the parts. The machine asks GitHub to delete an upload branch after saving the file. When the cloud Worker confirms a download with `file received ID`, the machine deletes that branch too. An interrupted transfer can leave a branch behind.

## How it works

`server/drivers/makers_cloud/` holds what all makers share. The machine starts its `program.ts` in place of an agent, one for each conversation, and speaks ACP to it. The drivers `claude_cloud` and `codex_cloud` each add a `maker.ts`, which starts a task, sends a message, reads its answer and stops a turn.

**The record.** The private folder of the conversation has the ID of the task, the open message, its answer and the result of each request. The program saves it before and after each effect. New words of the User are saved first, so they also stay after a Stop. The newest program holds the record. An older one cannot save, so it cannot send.

**A start** is a short hello with no work. If nobody knows if a start made a task, the program tries one more time. A task that got lost has no work, and the program listens only to the task in its record.

**The start of Claude** goes through `RemoteTrigger`, a tool of Claude Code, because only Claude Code can use the sign-in for this (`claude_cloud/scheduled_task.ts`). A small model makes the call. Claude Code asks for an approval, and the program says yes only to its own exact call, one time. It reads the result of the tool, and never the words of the model. The ID of the cloud environment comes from the text of the skill `/schedule`.

The program never changes a scheduled task, so two Tickets cannot change the project or the model of each other. The machine keeps the ID of each task, because Claude Code shows only the first page of the list. Before each start, the program reads the task again. If a person changed it or deleted it, the program makes a new one and leaves the other alone. Two first starts at the same moment can make two equal tasks, which does no harm.

**The answers of Claude** come through `regular-staff-answers`, because Claude has no way for a program to read a session. Each task has its branch `claude/NAME`, and each answer is a new file there. The first line of each message has this name and the code of the message. A push from Claude can go to each branch of that project, so the Worker signs each answer with a code that only its message has (HMAC). An answer without the right signature is no answer. Before the start and before each message, the program asks GitHub if the project is private. If not, it sends nothing.

**Messages** have a number. If the answer was lost, for example in a restart, the program sends the same message again with its number, and the Worker gives its answer again. An answer is saved before its first request runs. After a restart, the saved answer counts, and no second one. Claude takes messages in order. While a turn runs, Codex refuses a message, and the program tries again each 10 seconds.

**A turn that changed nothing** gets one more message, `NOTHING_CHANGED` in `rules.ts`: a Worker can write its answer only in the chat, where no message goes out, or stop because it finds no `staff` program. The record keeps what the turn changed and that the message was made, so a restart does not send it two times.

**Requests** come from one table, in `requests/table.ts`. The program splits the line itself and uses no shell. Start a command with `staff`, with the older `panels` or with the command itself. A command has the rights of its Ticket. Each write has an ID, so the home does it one time (see [Executor](executor.md)). A write has a result only after its receipt ended. Until then, the program asks the machine code again each 5 seconds, also after a restart. If the receipt is uncertain, the result is "not known". The program checks for Stop before each change. If a change has already gone out, the program reports its result. A Stop ends that wait and the running `staff` command. A request of a stopped turn, or of an earlier Stage, does not run. A proposal can still take its recap in the same reply when the Stage ends. The next message tells the Worker what ran, what did not run, and what is not known.

**Code.** The Worker pushes a branch and asks for `code take BRANCH`. That moves the checkout forward and never merges. `code pull-request open` and `code pull-request merge` use `gh`. A merge takes one exact commit: the one of `--head COMMIT`, or else the one that the branch held just before. If the branch moved, nothing is merged, and the Worker reads which commit it holds now. The result names the merged commit. A merge is allowed into each branch, also the default branch. It is a `gh pr merge` of the Ticket, so the permission ["Merge a pull request"](github.md#what-the-permissions-cover) decides, as for a Worker on a computer. With "Ask", a card waits in the chat. After your yes, Regular Staff merges that exact commit and tells the Worker, also if the yes comes late.
