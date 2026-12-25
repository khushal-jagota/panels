# Connections

A connection is one account of an outside service, such as a mail account. The User connects it once, and every agent on every machine can use it. Agents never see the login. The home keeps it, renews it and sends each action itself.

## The parts

- **The connector.** The package `@oomol-lab/open-connector` in its own process. It opens no port. The home sends it each call as a message, and it starts at the first call. A screen never shows its name. The code is in `server/connections/connector/`.
- **The permissions.** `server/connections/permissions/` is the one rule. A caller asks `ask` one question: can this agent or script do this on this account? The caller gives the account, the names of the tools or "request", and the input. The module looks up what each tool does. The answer is run, blocked with a reason, or wait for this card. The choices, the switch, script approvals and Undo stay inside. "Run" comes with a permit for one action, one time. The permit carries the account, the tools and the input, and whoever acts takes them from there.
- **The accounts.** `server/connections/accounts/` connects, signs in, checks and disconnects. It gives a login only for a permit, so nothing can reach a service without the question. `native_style.ts` refuses code that goes around this.
- **The way in.** Agents and scripts call `run` in `server/connections/service.ts`. It asks, acts and gives the result, the refusal or the card. A program of a service, such as `git`, asks `permissions.ask` itself. Its tools and its way to act come in as a `ServiceProgram`.
- **The cards.** An action that must ask, a sign-in that an agent needs and a permission change by The Boss each make a card in the chat of that agent. The code that delivers the answer is shared with key requests, in `server/request_cards/`.
- **The list of services.** `server/connections/catalog/services.json` ships with Regular Staff. `server/connections/tools/build_catalog.ts` writes it. `suggested.ts` beside it holds the order that a person sees first. The icons are two pictures in `assets/connections/`, one for each theme, and the list says where each icon is in them.
- **The screens.** Settings, Connections is `ConnectionSettings.svelte`. `connections/ConnectSheet.svelte` is the one sheet that connects a service or signs an account in again, from any screen.
- **The command.** `panels service` lists accounts and tools, runs a tool and asks for a sign-in.

```
 agent ── panels service run ──► permissions ─ permit ─► connector ──► service
                                    │                    ▲
                                    ├──► blocked         │
                                    └──► card ── Allow ──┘──► result prompt ──► agent
```

## Permissions

| Choice | Reading | Changing and deleting | Tools that do not say |
| --- | --- | --- | --- |
| No permissions | run | run | run |
| Ask before changes | run | ask | ask |
| Custom | per tool | per tool | per tool |

A new account starts on "Ask before changes". GitHub starts on "No permissions". The first Custom starts from what the account does at that moment, and a later Custom brings back its earlier choices. Under Custom, each tool is Allow, Ask or Off.

"Always allow" on a card opens that one tool, for every agent. If the account was on "Ask before changes", it goes to Custom, and older choices do not come back with it. "Always allow everything" sets the account to "No permissions".

A tool of an MCP address counts as reading or changing only if the service says so. The connector calls every other such tool "destructive", so Regular Staff shows "does not say".

`connector/tool_effect.ts` is the one place that says what a tool does. The connector marks some tools as reading that change something, and that file corrects them. A test fails when an update of the connector brings another tool with a doubtful mark. Then look at each tool that `tools/doubtful_reads.ts` prints, correct it or save it as looked at.

A request outside the list of tools asks each time, and its card shows the whole request. Under "No permissions" it runs. A script gets one approval for one account, until the script changes. The home gets the name and the SHA-256 of the script from the machine, so this shows a changed script and does not stop an agent that lies. The permissions of the account list each approved script, and the User can take an approval back with "Ask again".

An approval covers everything or only reading. "Only reading" lets the tools run that say they read, and the raw requests in `permissions/logic/raw_reads.ts`. It blocks all else, also under "No permissions". An approval on a card covers everything.

A script of Regular Staff itself is a built-in script. The home passes its name to `ask` or `run` as the caller, and no request from outside can do that. It always needs an approval, and without one it is blocked and makes no card. Its approval has no SHA-256, because each update would end it. The User takes it back with "Turn off".

The User and The Boss can change permissions. Only the User can answer a card. The Boss changes them with `panels service permissions`, and the chat shows the change with "Undo".

**Dangerous mode for connections** is one switch for all accounts. While it is on, nothing asks, and it answers the cards that wait. A tool that is Off stays blocked. Only the User can change it. The usual Dangerous mode does not cover connections.

## Cards and late answers

Each card brings its own words from `server/connections/cards/logic/card_words.ts`, so the web and the iPhone app say the same. "Needs a sign-in" and "Needs a key" share one shape, `connections/NeedCard.svelte`. A connection ask counts in Review, alerts and shows on the Lock Screen like a permission ask, and a sign-in request does so like a key request.

A card stays open after the turn of the agent ends. After "Allow once", the home checks again that the account is there and the tool is not Off. Then it does exactly that action one time and tells the agent the result. A `git push` is different, because the home does not have the files. The agent hears that it can do the same again, and that fits only the same request, one time. If the connector stops in the middle, the card says that the outcome is not known, and the home does not try again.

## Sign-in and renewal

The connector renews a login when it uses it. The home checks each account after a start and then once each day with a small read that needs no input. If the service refuses the login, the account shows "Signed out". Some services have no such read. Their next real use shows the fault.

One refusal does not stop an account. A service also refuses one calendar or one page that the person cannot open. So if the code can mean both, the home first does the small read, and stops the account only if the service refuses that too. A service without such a read stops its account only with a 401.

The caller gets the refusal back: the status of the service, its message, `Retry-After`, and for a direct request also `Link`. A direct request of a service can need another way to connect than the account has. For example, Slack takes one only from a sign-in, not from a key. The answer then says so.

Some services want an ID and a secret that the person makes there. Google calls this its setup for personal use. The connector keeps one such setup for each service, so the home keeps its own encrypted copy on each account. A new account can use the setup of another account. A Google setup works only for the Google account that made it, so another Google account needs its own, and Calendar and Drive of the same account do not.

The connector takes the address of the home only when it starts. If a sign-in brings another address, the home waits for the calls that run and then starts the connector again.

A sign-in ends at `/connections/oauth/callback` of the home. A sign-in that began in the iPhone app then goes to `panels://`, with no login, code or key in that address. If the service says that a new sign-in is the same person, the account keeps its permissions. If the service does not say who it is, the account keeps its permission choice and loses each tool that was on Allow.

## From another machine

A service can take minutes, so a call from a joined machine does not go through the ordered writes of its chat. It has its own way to the home (`server/executor/service_calls.ts`). The chat continues, and two calls run at the same time. The machine sends a call one time only. If the link breaks after that, or if the service does not answer in time, the agent hears "No answer came back. It can have happened."

## Files of a tool

A tool can give a file, such as a mail attachment. Its result then has a link `/files/connections/<file>`, and `panels file get <link>` copies the file on each machine. A result above 768 KB comes as such a file too, because a machine carries 1 MB at most. Only the agent that asked and the User can get the file. The User gets a download, never a page.

To give a file to a tool, an agent runs `panels service file <path>` and puts the printed object in the input of the tool. The card then shows the name of the file. An agent can send only its own files. The connector keeps each file for one day, 100 MB at most. The code is in `server/connections/files/`.

## An update of the connector

`server/connections/testing/connector_borders.ts` holds what the home takes for granted about the connector: its addresses, its error codes, one English sentence, where it keeps a file, and the list of services. A test runs it against the installed version. If the list of services changed, write it again with `tools/build_catalog.ts`.

## The logins and the key

The logins are in `connections/` beside the database, encrypted with the key in `connection-secrets/key`. The database knows a fingerprint of that key. If the key is missing or does not open the logins, the home still starts. It keeps the unreadable logins in `connections.no-key` and their key in `connection-secrets/key.before`, makes a new key and shows each account as signed out, with its permissions.

A [backup](backups.md) holds the encrypted logins and not the key. A restore by hand keeps the logins that are on the home if the present key opens them, because a service can have replaced those in the backup. An update that goes back takes the copy from its own backup, because the older connector cannot always read what the newer one wrote. After a restore, the home checks every account by itself, and an account waits for its check before its first use. An account without a login that works shows "Signed out". Requests that waited in the backup end, because the User can have answered them later. The check also settles each login that no account names. If the service says that it is the person of a signed-out account, that account takes it. If not, the home removes it. The home does not do this during a sign-in.

A new sign-in and this check remove an old login only from the home. They do not tell the service, because a service such as Google then ends each login of that person. "Disconnect" tells the service, except when another account is the same person.

A move of the server to another machine takes the logins and the key with it.
