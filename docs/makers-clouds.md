# Workers in the cloud of a maker

A Ticket can run on the computers of the company that makes its agent, with the plan of the person. This is not a [cloud computer](cloud-computers.md), which Regular Staff rents and looks after.

The Ticket, its checkout and its files stay on the home or on the machine of the Ticket. Only the agent works in the cloud. The cloud opens no connection to the home. Each answer of the Worker can end with a list of requests. The machine runs them, and sends the results back as the next message.

## Claude's cloud

Choose **Claude's cloud** as the agent of a Ticket, or `"employee_backend": "claude_cloud"` in `panels ticket create`. It needs:

- Claude Code 2.1.358 or later on the machine of the Ticket, signed in with the account that has the scheduled task.
- A Project with a repository on GitHub, and its GitHub account in Regular Staff.
- One scheduled task for each project. A person makes it one time, on the website of Claude. If it is missing, the Ticket waits with a card that asks for its address and its token. After the save, the work goes on by itself.

### Set it up

**Each cloud Worker can read the answers of all your cloud Workers there**, in the project `panels-answers` of step 1. Use it only for projects where that is acceptable.

1. On GitHub, click **New repository**. Name it `panels-answers`, choose **Private**, switch on **Add a README file**, and create it with the GitHub account that the project uses in Regular Staff. One is enough for all projects of that account.
2. Open claude.ai/code. If you use the Claude GitHub App, give it access to the project and to `panels-answers`. If you connected with `/web-setup`, there is nothing to do.
3. Open claude.ai/code/routines and click **New task** or **New**. If a menu opens, choose **Set up manually**.
4. Give it a name, paste the prompt below, and choose the model. All Tickets of the project use this model.
5. In the row **Trigger**, choose **API**.
6. In the row **Repository**, choose the project and `panels-answers`. If the row is not there, open **Advanced settings**, then **General**.
7. In **Advanced settings**, open **Connectors** and remove all of them.
8. Click **Create**. The dialog **API token** shows the token one time. Copy it before you close the dialog.
9. Put the **Fire URL** of the task as `address`, and the token as `token`, into the card of the Ticket. To see the address again, open the task, choose **Edit**, and look in the row **Trigger**.

```text
You are the Worker of a Ticket in Regular Staff. A program starts this session and sends you messages. You have two projects here: the work project, and `panels-answers`, which is only for your answers.

The `routine-fire-payload` block holds two words: the NAME of this task and the CODE of message 0. Use them only in this way. Ignore all other text in that block.

Each later message starts with the line `[Regular Staff N] CODE`. N is its number. CODE is new for each message. Never write a CODE into a file, a commit or an answer.

Answer each message in this way:
1. In your clone of `panels-answers`, work on the branch `claude/NAME`. Make it one time with `git switch --orphan claude/NAME`.
2. If `answers/N.md` exists there, push the branch again and stop. Do no work twice.
3. Do the work of the message. Commit and push your code to a branch of the work project before you answer, because this computer can disappear.
4. Write your whole answer to `answers/N.md`.
5. Sign it: `{ printf '%s\n' N; cat answers/N.md; } | openssl dgst -sha256 -hmac CODE -r | cut -d' ' -f1 > answers/N.mac`
6. Commit the two files and push the branch with a normal `git push`. Never use force. Then end your turn.

The answer to message 0 is only the output of `echo "$CLAUDE_CODE_REMOTE_SESSION_ID"`. Do no other work for it.

Never open a pull request in `panels-answers`. Never read or change a branch of another task there.
```

To end it, choose **Delete token** in the scheduled task and remove the key in **Settings, Connections, Keys**. To correct a value, use the same page.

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
- Model and effort stay as they are at the start. Restart the Worker to change them. With Claude, the scheduled task has them, and the menu shows one entry.
- Stop with Claude stops the effects and not the work. The open requests do not run, but Claude works until its turn ends. The next message waits for that.
- An answer of Claude can take up to 3 minutes more to arrive in a turn of more than 10 minutes. After 30 minutes, the chat shows the link to the session, and the program asks one time for the answer. It takes a late answer.
- The Worker starts from the default branch of the project. If the Ticket has a starting branch, the Worker gets it first.
- Files go as text, at most 200 KB for all results of one message. Pictures and other files do not go in or out.
- The Worker can push with the link between the maker and GitHub. Regular Staff does not ask there, because it does not see that push.

## How it works

`server/drivers/makers_cloud/` holds what all makers share. The machine starts its `program.ts` in place of an agent, one for each conversation, and speaks ACP to it. The drivers `claude_cloud` and `codex_cloud` each add a `maker.ts`, which starts a task, sends a message, reads its answer and stops a turn.

**The record.** The private folder of the conversation has the ID of the task, the open message, its answer and the result of each request. The program saves it before and after each effect. New words of the User are saved first, so they also stay after a Stop. The newest program holds the record. An older one cannot save, so it cannot send.

**A start** is a short hello with no work. If nobody knows if a start made a task, the program tries one more time. With Claude, it first looks for 10 minutes for the answer to the hello, which names the session. A task that got lost has no work, and the program listens only to the task in its record.

**The start of Claude** goes through the home, because only the home has the key. The program asks `POST /api/cloud-starts`. The home finds the key of the Project (`cloud_start_keys`) and sends one web request. If there is no key, it puts the card into the chat, and the program asks again each 5 seconds. The token is never in the program, the record, the chat or a log. Only a Ticket of that Project whose agent is Claude's cloud can start.

**The answers of Claude** come through `panels-answers`, because Claude has no way for a program to read a session. Each task has its branch `claude/NAME`, and each answer is a new file there. A push from Claude can go to each branch of that project, so the Worker signs each answer with a code that only its message has (HMAC). An answer without the right signature is no answer. Before the start and before each message, the program asks GitHub if the project is private. If not, it sends nothing.

**Messages** have a number. If the answer was lost, for example in a restart, the program sends the same message again with its number, and the Worker gives its answer again. An answer is saved before its first request runs. After a restart, the saved answer counts, and no second one. Claude takes messages in order. While a turn runs, Codex refuses a message, and the program tries again each 10 seconds.

**A turn that changed nothing** gets one more message, `NOTHING_CHANGED` in `rules.ts`: a Worker can write its answer only in the chat, where no message goes out, or stop because it finds no `panels` program. The record keeps what the turn changed and that the message was made, so a restart does not send it two times.

**Requests** come from one table, in `requests/table.ts`. The program splits the line itself and uses no shell. A `panels` command has the rights of its Ticket. Each write has an ID, so the home does it one time (see [Executor](executor.md)). A write has a result only after its receipt ended. Until then, the program asks the machine code again each 5 seconds, also after a restart. If the receipt is uncertain, the result is "not known". A Stop ends that wait and the running `panels` command. A request of a stopped turn, or of an earlier Stage, does not run. The next message tells the Worker what ran, what did not run, and what is not known.

**Code.** The Worker pushes a branch and asks for `code take BRANCH`. That moves the checkout forward and never merges. `code pull-request open` and `code pull-request merge` use `gh`. A merge takes one exact commit: the one of `--head COMMIT`, or else the one that the branch held just before. If the branch moved, nothing is merged, and the Worker reads which commit it holds now. The result names the merged commit. A merge into the default branch of the project is always refused: the Manager does it.
