# Credentials

A credential is a named API key that Regular Staff keeps for scripts that call outside services. An agent can use a key by name without the secret passing through a prompt, a chat message or a file that the agent writes.

## The parts

- **The store.** Encrypted values in the database, sealed with a separate local key file. A key can be a bearer token, a named header, basic authentication or a set of named fields.
- **The name.** A descriptive, reusable name such as `Panels_posthog_production`. No Project owns it.
- **The resolver.** A lookup on the host that turns a name into the secret when a script asks. See [Project measures](measures.md).
- **Requests.** An agent asks for a key from inside its conversation, and a card appears in Chat.
- **The command.** `panels credential` lists 30 names and their metadata by default, files requests and renames keys. Only `panels credential read`, for a running command, prints a value.

```
 agent ── panels credential request ──► card in its own conversation
                                              │
                         owner enters the key, or rejects
                                              │
                    store ◄── save ───────────┤
                      │                       ▼
                      │              result prompt ──► agent
                      ▼
          script asks for the name ──► resolver ──► secret, on the host
```

## Requests

The owner or Chief can save a value. Anyone above the requesting work can decline. A request does not stop the agent. The web and iPhone apps both answer it. The agent learns the result through an ordinary prompt. A saved value does not prove that the provider accepts it.

## Dangers

- The database and its key file belong together. Without the right key file, the stored secrets cannot be read. Do not reset the encrypted records to recover.
- This is not a sandbox. A name keeps the secret out of a script's source, but the running script receives it.

Regular Staff knows no provider's token rules. A script for an API that needs a signed or exchanged token makes that token itself from the stored fields.

## Keys for command runs

A command stage declares the names of the keys that its command uses (see [Worker steps](worker-steps.md#command-stages)). The command reads one with `panels credential read NAME`, which prints the value with no newline, so `KEY="$(panels credential read NAME)"` gives it to the command without a file. A bearer key prints its token and a header key its value. A fields or basic key needs `--field` to name one value.

The call goes to the command's machine code, which sends it to the home as "the command run of this Ticket and attempt". The home serves the value only when all of these hold:

- it sent that run to the asking machine;
- that machine is the home's own, because a saved key never leaves the home;
- the run has not ended, and its attempt is still the Ticket's open attempt;
- the stage declares the name.

Otherwise the command gets the reason, for example "This command stage does not declare the credential". An agent that runs the command gets a refusal: agents use names only. Machine code writes `[redacted:NAME]` in place of each value that the command read, in its output and log, so a printed key never reaches the proposal body or the run record. It matches the exact value, with or without the newlines at its end: a key that the command encodes first, for example in base64, is not found. The machine check is where sending declared keys to another machine for one run would go, if the owner chooses it.

## Keys that an agent prints

Machine code replaces a key with `[redacted]` in every event of every agent, before the event leaves the machine. So the notebook, the live view and the search get the clean text. It knows these forms: GitHub, Anthropic, OpenAI, Slack (`xox…`), AWS (`AKIA…`) and Google (`AIza…`, `AQ.Ab…`) keys, Google access and refresh tokens (`ya29.…`, `1//0…`), and private key blocks. A form needs its prefix and enough of the key, so a short example such as `gho_…` stays. It also replaces two exact values. `[redacted:PLAN_EXECUTOR_CAPABILITY]` stands for the private token that Regular Staff gives each agent process, and `[redacted:MACHINE_CREDENTIAL]` for the access key of the machine that runs the agent. The text of a failed delivery gets the check for the forms too.

These stay as they are:

- a key with no form in the list, such as a password or the access key of another machine;
- a key that arrives in two pieces in the live view. The finished message is one text, and it is clean;
- a piece of a key that an agent adapter cut before the check, such as the end of a long error text;
- the agent's own files on the machine;
- text that is saved already;
- text that an agent sends with a `panels` command, such as a proposal or a message.

## Code

- `server/credentials/`: the store, cipher, resolver, routes and CLI.
- `server/credentials/requests/`: requests and result delivery.
- `server/command_runs/home.ts`: the home's checks for a command run's key read. `server/command_runs/redaction.ts`: the redaction of read values.
- `server/conversation/backends/known_keys.ts`: the key forms. `server/executor/machine/runner/logic/key_redaction.ts`: the redaction of agent events.
- `web/src/components/conversation/ConversationCredentialRequestCard.svelte`: the web card.
- `ios/Panels/Features/Conversation/Views/ConversationCredentialCard.swift` and `ios/Panels/Features/Conversation/Logic/CredentialRequestEntry.swift`: the iPhone card.
