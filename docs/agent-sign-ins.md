# Agent sign-ins of the home

An agent normally uses the sign-in that a person made on its machine. A machine that the home marks has none. Its agents use one lasting sign-in or key that the home keeps. Codex takes "Sign in with ChatGPT". Claude, GitHub Copilot, Factory Droid, Qoder, Kilo Code and fx each take a key.

For ChatGPT, the home keeps the lasting part and renews it, and a machine gets only a token that ends after about one hour. A key is the same on each machine. A machine without the mark works as before.

## At the home

`AgentSignIns` in `server/agent_sign_ins/index.ts` is the one entry point.

- `use_on(tx, machine_id)` marks a machine. Each lease then tells that machine to use the sign-ins of the home.
- `is_signed_in(sql, backend_key)` answers from the database only, so it also works inside a write.
- `offers()` lists the agents that have a sign-in, with their models. It leaves out an agent whose service does not answer. If a company gives no list for a key, this is "Auto" and the models that the agent lists on another machine. It fails if no service answers.
- `material(backend_key, machine_id)` gives a marked machine its token, and says in how many milliseconds it ends and when a newer one exists.
- `list()` shows each sign-in without a secret: `signed_in`, `ended` or `none`, the account, and the number of open tasks on marked machines. It also gives what a screen needs to ask for one: the kind (`address` or `key`), the company, the page of the key, who pays, and the end.
- `start` gives the page to open. `finish` takes the address where the browser ended. It accepts only an answer to the newest `start`. `sign_out` is refused while tasks use the sign-in.
- `save_key(backend_key, key)` tests a key and keeps it. If the company refuses the key or does not answer, the home saves nothing.

A person uses `panels agent-sign-in start codex`, and then `panels agent-sign-in finish codex`. For a key, the command is `panels agent-sign-in key claude`, with the key on stdin. Only the User and The Boss can do this. If the browser runs on the home, the answer comes by itself: the home listens on `127.0.0.1:1455` while a sign-in is open, for 10 minutes at most. On another device the browser ends on a page that does not open. Then the person copies the address of that page. The routes are in `server/agent_sign_ins/routes.ts`.

The driver manifest names the kind of sign-in that an agent takes (`home_sign_in`). This is `'chatgpt'` or a `HomeKey` (`server/drivers/core/home_key.ts`), which describes the key of that agent. A kind is one class that keeps to `HomeSignIn` in `contracts.ts`: `server/agent_sign_ins/chatgpt/` or `server/agent_sign_ins/key/`. It knows no agent.

### ChatGPT

- The sign-in is saved as a [private text](connections.md#the-parts), so the database holds only sealed text.
- Each renewal replaces the lasting token, and OpenAI refuses an old one. So all that ask at one time share one renewal.
- OpenAI says when it gives the next token (`earliest_refresh_at`). Without that, the home renews 6 minutes before the end.
- If OpenAI does not answer, the home gives the present token until its end. The sign-in stays.
- If OpenAI says that the sign-in is used up, the home does not try again. The state is `ended`, and a person must sign in again. This also happens after a restore of an old backup, or if the key of Connections is lost.
- A lasting sign-in ends after 30 days without use, so the home renews it each day.

### A key

The person makes the key at the page of the company. The driver says where that page is, who pays, and which request tests the key without a cost. One class does the rest for each agent.

- The key is a private text with the name `agent_key:<agent>`. It also holds the models and the end date from the last test.
- The home tests the key each day, and when a machine asks and the last test is older than 10 minutes. All that ask at one time share one test.
- Only an answer that the driver names as a refusal ends the key. Then the home does not test it again, because some companies block a person after many wrong tries. With each other fault the key stays in use.
- A machine asks again after one minute, but only when an agent needs the key. So an idle machine asks nothing.
- `sign_out` removes the key from the home only. The person deletes it at the company too.

Claude does not say when a normal key ends, so `ends_at` is null.

## On the machine

`MachineSignIns` in `server/agent_sign_ins/machine/index.ts` asks the home for a token when an agent needs one. It keeps the token in memory only. No file, database, log or argument of a process holds it. Only an agent that reads its key from the environment has it there.

Codex gets a model provider whose sign-in is a command (`server/drivers/codex/runtime/home_sign_in.ts`). The command is `print_sign_in.ts`. It asks the machine code through a private socket and prints the token. Codex runs it again after one minute, and also when OpenAI refuses a token. So a new token reaches a turn that already runs.

An agent that takes a key only from its environment gets it from `secret()` on `HomeSignInOnMachine`, at its launch. It gets a replaced key at its next launch. Never put the key in `role_materials`, because that goes into the database.

- **The home is away.** A token stays good until its end. After that the command waits, and so does the turn. It goes on when the home is back. The card still shows the agent as signed in.
- **The sign-in ended.** The command fails, and the turn says to sign in again at the home. The next turn asks again.
- **After a restart** the machine still knows that it has the mark, from the empty file `run/uses-home-sign-ins`.

The Codex card does not offer a sign-in on that machine. It shows no usage, because Codex cannot read it with this sign-in. ChatGPT shows it.

An agent can run the command itself. The events of the agent then show `[redacted:AGENT_SIGN_IN]` or `[redacted]`, so the conversation and the home do not get the token. Codex writes the output of each command into its own session file on that machine, and there the token stays. It ends within the hour.

### An agent that reads its key from the environment

The key goes into the environment of the process of the agent (`server/drivers/acp/home_key.ts`), and nowhere else.

| Agent          | Test of the key                                                                                                    | Who pays                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------- |
| GitHub Copilot | The account at GitHub. It does not show if the key has the right for Copilot. The link of the page sets that right | the Copilot plan                   |
| Factory Droid  | Its `whoami`                                                                                                       | probably the plan: no page says it |
| Qoder CLI      | The exchange that Qoder itself does at its start. Its documents do not name it                                     | probably the plan: no page says it |
| Kilo Code      | A request for a model that does not exist. Kilo checks the key first                                               | Kilo credits                       |
| fx             | The credits of the Vercel AI Gateway                                                                               | pay by use                         |

This differs from Codex:

- **The agent and its commands can read the key.** The conversation shows `[redacted:AGENT_SIGN_IN]`. But an agent that prints its key can write it into its own session file on that machine.
- **The key does not end after an hour.** To end it, the person removes it on the page of the company.
- **A running agent keeps its key.** A new key reaches it at its next start.
- **fx does not say that a turn ended because of the key.** ACP gives no reason for a refusal. So the failed turn sends the person to the last message of fx, which names the key. After the home tested the key again, the next start asks for a new key.
