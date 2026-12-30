# Agent sign-ins of the home

An agent normally uses the sign-in that a person made on its machine. A machine that the home marks has none. Its agents use one lasting sign-in or key that the home keeps. Codex, OpenCode and Pi take "Sign in with ChatGPT". Claude, Antigravity, GitHub Copilot, Factory Droid, Qoder, Kilo Code and fx each take a key. Oh My Pi, Maki and MastraCode share one key of OpenAI.

For ChatGPT, the home keeps the lasting part and renews it, and a machine gets only a token that ends after about one hour. A key is the same on each machine. A machine without the mark works as before.

## At the home

`AgentSignIns` in `server/agent_sign_ins/index.ts` is the one entry point.

- `use_on(tx, machine_id)` marks a machine. Each lease then tells that machine to use the sign-ins of the home.
- `state(sql, backend_key)` answers from the database only, so it also works inside a write.
- `signed_in_at_ms(sql, backend_key)` says when a person last signed in. A renewal does not change it.
- `offers()` lists the agents that have a sign-in, with their models. It leaves out an agent whose service does not answer. If a company gives no list for a key, this is "Auto" and the models that the agent lists on another machine. It fails if no service answers.
- `material(backend_key, machine_id)` gives a marked machine the token of an agent that works there, and says in how many milliseconds it ends and when a newer one exists. See [Which agents a machine can ask for](#which-agents-a-machine-can-ask-for).
- `list()` shows each sign-in without a secret: `signed_in`, `ended` or `none`, the account, and the number of open tasks on marked machines. It also gives what a screen needs to ask for one: the kind (`address` or `key`), the company, the page of the key, who pays, and the end. If no page of the company says who pays, that is null, and no screen guesses it. `agents` names all agents that use the same sign-in, so a screen shows one row for them. `problem` says why nobody can sign in now, for example because the home does not have the program of the agent.
- `start` gives the page to open. `finish` takes the address where the browser ended. It accepts only an answer to the newest `start`. A newer `start` or a `sign_out` also counts while the company still answers an older `finish`, which then saves nothing. `sign_out` is refused while tasks use the sign-in.
- `save_key(backend_key, key)` tests a key and keeps it. If the company refuses the key or does not answer, the home saves nothing. If the person gives a newer key or signs out during the test, the older key is not saved.

A person uses `panels agent-sign-in start codex`, and then `panels agent-sign-in finish codex`. For a key, the command is `panels agent-sign-in key claude`, with the key on stdin. Only the User and The Boss can do this. If the browser runs on the home, the answer comes by itself: the home listens on `127.0.0.1:1455` while a sign-in is open, for 10 minutes at most. On another device the browser ends on a page that does not open. Then the person copies the address of that page. The routes are in `server/agent_sign_ins/routes.ts`.

The driver manifest names the kind of sign-in that an agent takes (`home_sign_in`). This is `'chatgpt'`, a `HomeKey` (`server/drivers/core/home_key.ts`), which describes the key of that agent, or an `OwnProgramSignIn` (`server/drivers/core/own_program.ts`), which gives the commands of the agent's own program. A kind is one class that keeps to `HomeSignIn` in `contracts.ts`: `server/agent_sign_ins/chatgpt/`, `server/agent_sign_ins/key/` or `server/agent_sign_ins/own_program/`. It knows no agent.

### The accounts of a person

A marked machine has none of the [accounts](conversations.md#several-accounts-of-one-agent) that a person has on the other machines. `account_for_start` in `server/agent_accounts/index.ts` is the one rule. A start without a named account uses the sign-in of the home, whatever the default account is. An added account is refused, also before a move to the cloud reserves a computer. The model menu and the messages show no account there. So a choice there that names no account means the first account (`account_choice` in `server/agent_accounts/choice.ts`). The same rule holds for the choice on the first message of a conversation (`pick_against` in `server/message_delivery/service.ts`). The iPhone names the saved values on each first message, so only a change of them is a choice. The model menu of the web page names the first account at each choice there; it learns from `runs_on_first_account` in the start values that the machine is marked. A restart without a choice keeps the saved account and is refused again. The refusal names the first account, and the red line of the Ticket offers it in the Account menu. Nothing is selected there before the person chooses, because another account can mean another bill.

### Which agents a machine can ask for

`agents_on` in `server/agent_sign_ins/agents_on.ts` is the one rule. It reads the records of the home at each question. These agents work on a machine:

- the chosen agent of its Ticket, its Manager or The Boss
- the agent that reviews the open proposal of its Ticket
- each agent whose process the home started there and did not stop

The home refuses each other agent with `agent_sign_in_needed`, and the machine then forgets its secret. So a change of the agent works at the next question, without a restart. The rule is about the agent that asks: three agents share one key of OpenAI, but the machine gets it only for the one that works there.

The home does not ask the machine for the card of another agent. It makes that card from `offers()`, so a person can still choose the agent (`card_from_home` in `server/cloud/offered_cards.ts`). The card does not know if the program of the agent is on the machine. The machine says that after the choice.

### A home that does not run the agents

A trial home, or a second home on the same data, does not renew a sign-in (`may_renew`), because each renewal uses up the last one. It gives the present token until its end.

When the server stops, it starts no renewal. It waits up to 10 seconds for a renewal that runs (`RENEWAL_STOP_MS`), also when the program of an agent does it. After that a program is killed. On Linux the service of the home has `KillMode=mixed`, so systemd signals only the main process and the wait also protects the program of an agent.

### ChatGPT

- The sign-in is saved as a [private text](connections.md#the-parts), so the database holds only sealed text.
- Each renewal replaces the lasting token, and OpenAI refuses an old one. So all that ask at one time share one renewal.
- OpenAI says when it gives the next token (`earliest_refresh_at`). Without that, the home renews 6 minutes before the end.
- If OpenAI does not answer, the home gives the present token until its end. The sign-in stays.
- If OpenAI says that the sign-in is used up, the home does not try again. The state is `ended`, and a person must sign in again. This also happens after a restore of an old backup, or if the key of Connections is lost.
- A lasting sign-in ends after 30 days without use, so the home renews it each day.
- If a newer sign-in replaces one that OpenAI still answers, the home drops the older tokens and does not revoke them. We do not know if a revoke also ends the newer sign-in of the same account.

### A key

The person makes the key at the page of the company. The driver says where that page is, who pays, and which request tests the key without a cost. One class does the rest for each agent.

- The key is a private text with the name `agent_key:<agent>`. It also holds the models and the end date from the last test.
- The home tests the key each day, and when a machine asks and the last test is older than 10 minutes. All that ask at one time share one test.
- Only an answer that the driver names as a refusal ends the key. Then the home does not test it again, because some companies block a person after many wrong tries. With each other fault the key stays in use.
- A machine asks again after one minute, but only when an agent needs the key. So an idle machine asks nothing.
- Agents whose keys have the same `shared_as` use one key (`agent_key:<name>`). The person gives it one time, and a sign-out ends it for all of them. It is refused while a task of one of them runs.
- `sign_out` removes the key from the home only. The person deletes it at the company too.

Claude does not say when a normal key ends, so `ends_at` is null.

**Make one key only for Regular Staff.** Give it an end date on the page of Claude. Put it in a workspace of its own and set a spending limit for that workspace in the Claude Console. Then you can end this key at any time, and nothing else stops.

Antigravity takes a Gemini key. The person pays Google for each use, and the Antigravity plan does not count. [Google's terms](https://antigravity.google/terms) do not permit its Antigravity sign-in in other software, so the home does not keep that one.

Oh My Pi, Maki and MastraCode take a key of OpenAI, and the person pays OpenAI for each use. They cannot use the ChatGPT plan here: OpenAI permits it only in an application that signs in under its own name, and these three have no such sign-in.

### The agent's own program

OpenAI lets a person use the ChatGPT plan only in the application that the person connected. So OpenCode and Pi sign in with their own program and under their own name. Each has its own sign-in. The home needs the program: OpenCode 2.6.7 or newer, or Pi 1.11.0 or newer. It does not install or update one.

- The program keeps the lasting sign-in in its own files, in `agent-sign-ins/<agent>` beside the database. Only the account of the home can read this folder. It is apart from the OpenCode or Pi that the person uses.
- No backup and no move of the home takes this folder. After a move, the person signs in again.
- The program renews the token. One program at a time works in the folder, so all that ask share one renewal. A renewal uses no model.
- If the program fails, the home gives the present token until its end, and tries again after 30 seconds. No program says if OpenAI refused the sign-in. So the state is `ended` when a program did not renew for 15 minutes and OpenAI answers.
- A new sign-in works in `<agent>.next` and replaces the old one only when it is complete. A newer `start` ends an open one first. If the person already approved that one, it waits until it is complete.
- `finish` opens the address where the browser ended, because the program waits there for it.
- `sign_out` runs the sign-out of the program and then removes the folder. A machine can hold the present token in memory until that token ends, one hour at most. Panels does not tell OpenAI. A person ends the access at OpenAI in ChatGPT, in Settings > Security and login > Sign in with ChatGPT ([OpenAI's page](https://learn.chatgpt.com/docs/sign-in-with-chatgpt), read on 25 December 2026).
- The output of the program can hold the lasting sign-in, so no log and no error has it.

## On the machine

`MachineSignIns` in `server/agent_sign_ins/machine/index.ts` asks the home for a token when an agent needs one. It keeps the token in memory only. No file, database, log or argument of a process holds it. Only an agent that reads its key from the environment has it there.

Codex gets a model provider whose sign-in is a command (`server/drivers/codex/runtime/home_sign_in.ts`). The command is `print_sign_in.ts`. It asks the machine code through a private socket and prints the token. Codex runs it again at the first request after 5 seconds, and also when OpenAI answers 401. So a new token reaches a turn that already runs.

Claude gets the same command as its `apiKeyHelper` setting (`server/drivers/claude/runtime/home_sign_in.ts`), as an argument at its start and in no settings file. So its tools do not inherit the key. Claude runs the command again after five minutes, and also when Claude's service refuses the key. The card shows no plan usage for a key. The Claude Console shows its use.

Claude ends the command after 10 minutes and tries it two more times. So if a machine has no key yet and the home stays away for longer, the turn fails and says that the home did not answer.

OpenCode and Pi load an add-on of ours (`home_sign_in_addon` in the folder of each driver). It runs the same command before each request, so a new token also reaches a turn that already runs. It also hides the models that the ChatGPT plan does not have. OpenCode gets the add-on through `OPENCODE_CONFIG_CONTENT`, and Pi through `-e`. Neither writes the token to a file.

An agent that takes a key only from its environment gets it from `secret()` on `HomeSignInOnMachine`, at its launch. It gets a replaced key at its next launch. Never put the key in `role_materials`, because that goes into the database.

Antigravity gets its key as a message on its own pipe (ACP `authenticate`), so the key is in no file, argument or environment variable. A version of `agy` that does not list this method does not start there. The program lists its models before Google sees the key, so the card asks the home if the key is good.

- **A token that ended.** OpenAI answers it with 400 "Bad Request" and not with 401, so no agent asks for a new one, and the turn fails. So the machine gives out only a token that lives for two more minutes. Otherwise it asks the home and waits.
- **After a sleep** the time of day of a cloud computer can be late for some seconds ([Fly](https://fly.io/docs/reference/suspend-resume/)), so an ended token can look good. The machine uses a token without a question only if the home gave it in the last 20 seconds, by a clock that stands still in a sleep. A computer sleeps 30 seconds after its last work, so no sleep hides in that time. Codex measures its 5 seconds with such a clock too. Keep both times shorter than 30 seconds.
- **The home is away.** If it does not answer in 10 seconds, the machine gives the token that it has, until two minutes before the end. After that the command waits, and so does the turn. It goes on when the home is back. The card still shows the agent as signed in.
- **The sign-in ended.** The command fails, and the turn says that the agent needs a new sign-in or a new key. The end of the turn then has the mark `sign_in_needed`. The driver sets it when the service refuses the sign-in, and `adapters.ts` sets it when the home said that it has none. On a machine with its own sign-ins it is never set. After the new sign-in, the agent [goes on by itself](cloud-computers.md#when-something-is-wrong).
- **After a restart** the machine still knows that it has the mark, from the empty file `run/uses-home-sign-ins`.

The Codex card does not offer a sign-in on that machine. It shows no usage, because Codex cannot read it with this sign-in. ChatGPT shows it.

An agent can run the command itself. The events of the agent then show `[redacted:AGENT_SIGN_IN]` or `[redacted]`, so the conversation and the home do not get the token. Codex writes the output of each command into its own session file on that machine, and there the token stays. It ends within the hour.

**An agent that works with a key can read that key.** If it prints the key, Claude Code writes the key into its own session file on that machine, under `~/.claude/projects/`. The key does not end by itself. The file stays on the machine and goes away with it:

- A move of the work starts a fresh conversation from the record. It takes only the `artifacts/` and `logs/` folders of a Ticket or the home folder of a Manager.
- The usage reader opens the session files on the machine and sends only counts, names of models and times, and no text of a session.
- A failure report holds only a short error text.

### An agent that reads its key from the environment

The key goes into the environment of the process of the agent (`server/drivers/acp/home_key.ts`), and nowhere else.

| Agent          | Test of the key                                                                                                    | Who pays                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| GitHub Copilot | The account at GitHub. It does not show if the key has the right for Copilot. The link of the page sets that right | the Copilot plan                   |
| Factory Droid  | Its `whoami`                                                                                                       | no page says it |
| Qoder CLI      | The exchange that Qoder itself does at its start. Its documents do not name it                                     | no page says it |
| Kilo Code      | A request for a model that does not exist. Kilo checks the key first                                               | Kilo credits                       |
| fx             | The credits of the Vercel AI Gateway                                                                               | pay by use                         |

This differs from Codex:

- **The agent and its commands can read the key.** The same limits as above hold. To end the key, the person removes it on the page of the company.
- **A running agent keeps its key.** A new key reaches it at its next start. So a process whose key was refused takes no more prompts, and the next prompt starts a new one.
- **Without a good key, the agent does not start.** The message of the person is refused, and the person sends it again after the new key.
- **fx does not say that a turn ended because of the key.** ACP gives no reason for a refusal. So the failed turn sends the person to the last message of fx, which names the key. After the home tested the key again, the next start asks for a new key.
