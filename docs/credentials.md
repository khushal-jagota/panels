# Credentials

A credential is a named API key that Regular Staff keeps for scripts that call outside services. An agent can use a key by name without the secret passing through a prompt, a chat message or a file that the agent writes.

## The parts

- **The store.** Encrypted values in the database, sealed with a separate local key file. A key can be a bearer token, a named header, basic authentication or a set of named fields.
- **The name.** A descriptive, reusable name such as `Panels_posthog_production`. No Project owns it.
- **The resolver.** A lookup on the host that turns a name into the secret when a script asks. See [Project measures](measures.md).
- **Requests.** An agent asks for a key from inside its conversation, and a card appears in Chat.
- **The command.** `panels credential` lists names and metadata, files requests and renames keys. It never carries a secret.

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

## Code

- `server/credentials/`: the store, cipher, resolver, routes and CLI.
- `server/credentials/requests/`: requests and result delivery.
- `web/src/components/conversation/ConversationCredentialRequestCard.svelte`: the web card.
- `ios/Panels/Features/Conversation/Views/ConversationCredentialCard.swift` and `ios/Panels/Features/Conversation/Logic/CredentialRequestEntry.swift`: the iPhone card.
