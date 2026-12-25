# Agent sign-ins of the home

An agent normally uses the sign-in that a person made on its machine. A machine that the home marks has none. Its agents use one lasting sign-in that the home keeps. Now this is "Sign in with ChatGPT", for Codex.

The home keeps the lasting part and renews it. A machine gets only a token that ends after about one hour. A machine without the mark works as before.

## At the home

`AgentSignIns` in `server/agent_sign_ins/index.ts` is the one entry point.

- `use_on(tx, machine_id)` marks a machine. Each lease then tells that machine to use the sign-ins of the home.
- `is_signed_in(sql, backend_key)` answers from the database only, so it also works inside a write.
- `offers()` lists the agents that have a sign-in, with their models. It asks the service, so it can fail.
- `material(backend_key, machine_id)` gives a marked machine its token, and says in how many milliseconds it ends and when a newer one exists.
- `list()` shows each sign-in without a secret: `signed_in`, `ended` or `none`, the account, and the number of open tasks on marked machines.
- `start` gives the page to open. `finish` takes the address where the browser ended. It accepts only an answer to the newest `start`. `sign_out` is refused while tasks use the sign-in.

A person uses `panels agent-sign-in start codex`, and then `panels agent-sign-in finish codex`. Only the User and The Boss can do this. The browser ends on a page that does not open, because nothing listens on that address, and the person copies the address. The routes are in `server/agent_sign_ins/routes.ts`.

The driver manifest names the kind of sign-in that an agent takes (`home_sign_in`). A kind is one class that keeps to `HomeSignIn` in `contracts.ts`, such as `server/agent_sign_ins/chatgpt/`. It knows its service and no agent.

### ChatGPT

- The sign-in is saved as a [private text](connections.md#the-parts), so the database holds only sealed text.
- Each renewal replaces the lasting token, and OpenAI refuses an old one. So all that ask at one time share one renewal.
- OpenAI says when it gives the next token (`earliest_refresh_at`). Without that, the home renews 6 minutes before the end.
- If OpenAI does not answer, the home gives the present token until its end. The sign-in stays.
- If OpenAI says that the sign-in is used up, the home does not try again. The state is `ended`, and a person must sign in again. This also happens after a restore of an old backup, or if the key of Connections is lost.
- A lasting sign-in ends after 30 days without use, so the home renews it each day.
