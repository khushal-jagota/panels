# Connections

Connections holds the logins and keys that people and agents use for outside services. What stays outside is [at the end](#what-does-not-go-through-connections). There are two kinds:

- **An account** of a service, such as a mail account. The User connects it once, and every agent on every machine can use it. Regular Staff uses the login and does not give it to an agent. The home keeps it, renews it and sends each action itself.
- **A saved key** with a name, for a service that is not in the list. A script or a command asks for it by name.

## The parts

- **The connector.** The package `@oomol-lab/open-connector` in its own process. It opens no port. The home sends it each call as a message, and it starts at the first call. A screen never shows its name. The code is in `server/connections/connector/`. A name or an ID in the input of a tool stays inside its own part of the address. If it changes the rest of the address, `plain_addresses.ts` stops the request and the agent hears it.
- **The permissions.** `server/connections/permissions/` is the one rule. A caller asks `ask` one question: can this agent or script do this on this account? The caller gives the account, the names of the tools or "request", and the input. The module looks up what each tool does. The answer is run, blocked with a reason, or wait for this card. The choices, the switch, script approvals and Undo stay inside. "Run" comes with a permit for one action, one time. The permit carries the account, the tools and the input, and whoever acts takes them from there. The module also knows the login that each decision was made for. For a card, that is the login at the moment of the answer. A caller that decided earlier can bring its own (`made_for`).
- **The accounts.** `server/connections/accounts/` connects, signs in, checks and disconnects. Each way to sign in has the same shape (`ways/contracts.ts`): start, connect with a key, check, end. `ways/connector.ts` holds the ways of the connector. `ways/program.ts` holds the ways of a service with its own program, such as the short code of GitHub. The rest of Accounts does not know which one it uses.
- **The logins.** `accounts/logins.ts` gives a login only for a permit, so no action or read of an account can reach a service without the question. In the same step it compares the login of the account with the login of the decision (`logic/made_for.ts`). The same login is good, and so is another login of the same known person. Any other login is refused before the permit is used, so the action surely did not happen. It is also the one place that decides if a refused login is dead. The daily check asks too, with `for_regular_staff`, which allows only reads. Only the steps of a sign-in come before a permit: the service confirms the new login, says whose it is and lists its tools.
- **The two ways in.** Both are in `server/connections/service.ts`. Agents and scripts call `run`, and the connector acts. A program of ours, such as `git`, calls `use` and acts itself: `use` asks, gives the login to one function and judges the answer. No permit is visible outside. `native_style.ts` refuses code that goes around this. Other areas read the accounts of a service with `connected_accounts` in `connected.ts`.
- **The saved keys.** Names, fields and sealed values in the database of the home. They do not go through the connector. The home makes one `SavedKeys` (`server/connections/keys/index.ts`) at its start, and each part that needs a key gets it: `get`, `resolve`, `list`, `save`, `replace_value`, `rename`, `remove`. `set` saves, replaces or removes a key of the home by its name. `move_in` takes over an old setting one time. The requests for a key are in `keys/requests/`.
- **Private texts.** `server/connections/private_texts.ts` seals a secret that the home itself needs, such as its sign-in or key for an agent: `save`, `open`, `remove`. The names have two fixed forms in the code. No list shows one. Only `server/agent_sign_ins/` reads them, and it gives a sign-in only to a machine that the home marked. `open` says that nothing is there if the key was lost.
- **The vault.** `server/connections/vault.ts` holds the one key that seals the logins and the saved keys. It opens itself at each use, and only it decides that the logins are lost. Only a backup, a restore and a move of the server get the key or its place, through `home_files.ts`.
- **Who waits.** Other areas ask `server/connections/waiting.ts` if a card waits for a person. They do not read the tables. `server/tools/native_style.ts` has a list of the files that other code can use, and refuses each other import and each use of these tables. It reads the text of the code, so it stops a mistake and not a trick.
- **One sign-in, one card in Review.** Each chat that needs a sign-in has its own card in the chat. `sign_in_rows` in `waiting.ts` gives the sign-in to one page in [Review](review.md): the page of the first who asked and that Review can show. The card there names the others who wait. Cards of the same second keep the order in which they were made. Nothing stores the choice. When it changes, or when one more chat waits, the publication of a conversation publishes the chats that it touches again. Each new sign-in makes one alert, also if a question of the same chat already waits. A chat that waits for a sign-in that another chat asked for makes none.
- **The cards.** An action that must ask, a sign-in that an agent needs and a permission change by The Boss each make a card in the chat of that agent. The code that delivers the answer is shared with key requests, in `server/request_cards/`. It saves each message before it sends it. If the server stops or pauses before the chat takes the message, the next start or the end of the pause sends it. If the server stops after a sign-in and before it closed the card of each chat, the next start or the end of a pause closes the others. After a restore of a backup it does not. The chat itself recovers a message that it already took.
- **The list of services.** `server/connections/catalog/services.json` ships with Regular Staff. `server/connections/tools/build_catalog.ts` writes it. `suggested.ts` beside it holds the order that a person sees first. The icons are two pictures in `assets/connections/`, one for each theme, and the list says where each icon is in them.
- **The screens.** Settings, Connections is `ConnectionSettings.svelte`. `connections/SavedKeys.svelte` is its "Keys" part. It shows names, and never a saved value. `connections/ConnectSheet.svelte` is the one sheet that connects a service or signs an account in again, from any screen.
- **The iPhone app.** It has the same page, sheet, cards and sidebar card as the web. [The app’s README](../ios/README.md) says how.
- **The commands.** Start with `staff service search "send email"`. Use `--service gmail` to narrow the search and `staff service tools gmail` to inspect the catalog before sign-in. A separate thread searches local action names and descriptions. The home and the offline machine use their own account lists. Only `staff service request` asks for a sign-in and `staff service run` runs a tool. `staff credential` lists the names of saved keys, asks for a key and renames one.

```
 agent ── staff service run ──► permissions ─ permit ─► connector ──► service
                                    │                    ▲
                                    ├──► blocked         │
                                    └──► card ── Allow ──┘──► result prompt ──► agent
```

## Permissions

| Choice             | Reading  | Changing and deleting | Tools that do not say |
| ------------------ | -------- | --------------------- | --------------------- |
| No permissions     | run      | run                   | run                   |
| Ask before changes | run      | ask                   | ask                   |
| Custom             | per tool | per tool              | per tool              |

A new account starts on "Ask before changes". GitHub starts on "No permissions". The first Custom starts from what the account does at that moment, and a later Custom brings back its earlier choices. Under Custom, each tool is Allow, Ask or Off.

"Always allow" on a card opens that one tool, for every agent. If the account was on "Ask before changes", it goes to Custom, and older choices do not come back with it. "Always allow everything" sets the account to "No permissions".

A tool of an MCP address counts as reading or changing only if the service says so. The connector calls every other such tool "destructive", so Regular Staff shows "does not say".

`connector/tool_effect.ts` is the one place that says what a tool does. The connector marks some tools as reading that change something, and that file corrects them. A test fails when an update of the connector brings another tool with a doubtful mark. Then look at each tool that `tools/doubtful_reads.ts` prints, correct it or save it as looked at.

A request outside the list of tools asks each time, and its card shows the whole request. Under "No permissions" it runs. A script gets one approval for one account, until the script changes. `server/command_approvals/` stores it. The home gets the name and the SHA-256 of the script from the machine, so this shows a changed script and does not stop an agent that lies about a file. A script in a request must be a file with its full path, so no request can name a script that the home runs itself, such as a chart script. The permissions of the account list each approved script, and the User can take an approval back with "Ask again".

An approval covers everything or only reading. For a script of an agent, "only reading" lets the tools run that say they read. It blocks all else, also under "No permissions". An approval on a card covers everything.

A script of Regular Staff itself is a built-in script. The home passes its name to `ask` or `run` as the caller, and no request from outside can do that. It always needs an approval, and without one it is blocked and makes no card. Its approval has no SHA-256, because each update would end it. The User takes it back with "Turn off".

A built-in script that only reads has its own list in `permissions/logic/built_in_scripts.ts`: the tools by name, and the requests outside the list of tools. The list holds for each approval, also for one that covers everything. All else is blocked and never makes a card, also a tool that says it reads. A test fails when a tool of the list is gone or no longer says that it reads. Only the approval counts, so a tool that is Off for agents does not stop a built-in script. A signed-out account does.

The memory ([Self-improving staff](memory.md)) is a built-in script with a switch of its own, "Learn from this account". The list of approved scripts leaves it out, so that the page shows it one time. "Off" and the choices for each tool are for agents. They do not stop the memory, and only its own switch does.

Only the User can change People access in Connections. Each account starts with access off. This choice works independently of memory. Connections shows it for each service in the People read list. The only saved choice is the built-in script approval for that account. For Gmail, People can read the profile, addresses the account can send from and their verification status, history, messages and attachments. Only the caller can authorize a send.

Turning People off or disconnecting calls `account_gone` in the same transaction that removes approval. Replacing the login with another person also ends access. An expired login keeps the approval and data. Connections tracks each People read through `run` and cancels it through the connector. For work across several calls, wrap the whole read in `connections.accounts.people.read(account_id, work)`. Check the supplied abort signal before saving a result.

Each People store registers `connections.accounts.people.on_account_gone((tx, account_id) => ...)` at setup. Use that transaction to delete only imports from that account. Keep User writing and imports from other accounts.

People excludes the person's own addresses before it matches pages or finds new contacts. Each person supplies their own list of connected accounts with People on. Switching off or disconnecting an account removes its contribution on the next read.

- Gmail supplies the profile address and verified Send As addresses. People asks only for the address and verification status from Send As. It does not collect signatures or mail server settings. An address that only receives mail can be missing.
- Linked WhatsApp supplies the account's international number. A contact's internal ID cannot supply a number.
- The Mac marks outgoing iMessages but gives no list of the person's addresses. Its account ID is not a contact address.
- A future personal setting can let a person enter missing addresses, for example those selected in Messages settings on the Mac. These entries stay with the person when an account goes away. There is no entry screen yet.

The Gmail adapter in `server/people/messages/gmail/` reads the current mark from the profile and follows mailbox history for received and sent mail. It searches older mail by sender and recipients. Treat marks, page tokens, message IDs and file IDs as opaque. An expired mark requires a fresh history read. Both reads include newsletters and sales mail. History accepts individual addresses and company domains such as `@northlight.example` together. Both reads skip spam, trash and drafts before fetching bodies. When a file opens, Connections streams separate attachments into temporary files. People reads the bytes and removes the temporary file.

Give each outgoing message a unique attempt ID and keep it for delivery checks. The adapter checks Sent by Message-ID. If that search misses, it searches Sent by recipient and checks the X-People-Attempt header on each candidate. A miss leaves delivery uncertain. Only a refusal before sending establishes that mail did not go out. A pending action in Connections also leaves delivery uncertain. Never repeat a send automatically.

The User and The Boss can change permissions. Only the User can answer a card. The Boss changes them with `staff service permissions`, and the chat shows the change with "Undo".

A chart script calls `service(account, tool, input)` ([Project measures](measures.md)). It gets the same rule as an agent, so a reading tool runs with no ask. If the script needs something that asks, its run fails with the reason, and one card appears in the chat of the agent that asked for the run. After the answer, the agent runs it again. A daily run has no chat, so it fails and says that an agent must run the script first.

**Dangerous mode for connections** is one switch for all accounts. While it is on, nothing asks, and it answers the cards that wait. A tool that is Off stays blocked. Only the User can change it. Dangerous mode for the agents and the modes of the agent programs do not cover connections.

## Ready-made checks

The connector has 14 checks that say what is new in a service since a starting point, for example new mail in Gmail. They stand in the list of tools with a name that starts with `check:`, and they count as reading. The input has `config` and `checkpoint`, and the answer has `events`, the next `checkpoint` and `hasMore`. The first call, without a checkpoint, gives only a starting point. A check is a line of its own in the permissions of the account. So if a person turns a tool such as "read messages" to Off, the check for new mail still gives the text of new mail until its own line is Off. The code is `connector/checks.ts`.

A caller of `run` can say `only_reads`. Then each tool that does not say that it reads is refused, also under "No permissions" and in Dangerous mode for connections. If the account is signed out, `run` answers with the code `signed_out`, also when the home knew it before.

## Cards and late answers

The card of a [sub-agent](subagents.md) stands in the chat of the agent that asked, and it names the sub-agent. The result goes to the sub-agent, and the card shows what became of it there, also after a restart.

Review and chat open the same permission card. Press the title to hide or show the request. A long request has “Show all”. After an answer the title and result stay together. A failure opens the card and shows the reason. A wider grant, such as “Always allow”, is in the menu on the main button.

The home names the action in `server/connections/cards/logic/card_words.ts`. The web, iPhone, Slack and Telegram share the request lines from `server/shared/connection_answers.ts`. A listed tool keeps its own name in words. A tool at an added address keeps its exact name. A direct request starts with the method and path. Its lines include the query, body, headers, nested lists and empty values. Hidden characters appear as codes. A Git push shows each branch with “New commits” or “Deleted”. A script that asks to use an account shows its name and account without repeating its ID. A command or script that Regular Staff runs shows its text, accounts and key names.

All chats that wait for one sign-in are one card in Review and one alert, but each of them still says that it needs an answer. The sign-in ends the cards of all of them, and so does “No”. Each agent hears the result. “No” counts only for the cards that wait at the press. If one card cannot be saved, it stays open, and the agents of the other cards still hear the end.

A card stays open after the turn of the agent ends. After "Allow once", the home checks again that the account is there and the tool is not Off. Then it does exactly that action one time and tells the agent the result. A `git push` is different, because the home does not have the files. The agent hears that it can do the same again, and that fits only the same request, one time. If the connector stops in the middle, or the home has a fault after the action began, the card says that the outcome is not known, and the home does not try again. If the fault came before, the card says that nothing was done.

## A program of ours

`use(caller, action, act)` takes the account, the names of the tools, the input for the card, and what happens after a late "Allow". `act` gets the login and sends the request. It gives back its result, or "not signed in" together with a way to pass that answer on.

- If the login still works, the refusal was about something else, and the caller gets the answer of the service.
- If the login is dead, the account shows "Signed out", the request for a sign-in appears in the chat of the agent, and the agent hears it. The same happens after a late "Allow", and the card says it.

`use` holds back an update of the home only during the question and the mark on the account, and not while `act` runs. So a large `git push` does not hold an update back, and an update or a stop can cut it. The agent then hears that it can have happened. During an update or a move, `use` refuses the question before anything goes out.

A service brings its program as a `ServiceProgram` (`contracts.ts`): its tools, `send` for a late "Allow", `login_works`, and the start and the end of its sign-in. A script of Regular Staff can call `use` with its name and needs an approval, as in `run`. The caller null is the home in its own work, such as a checkout. It only reads, and nobody can turn it off.

### A login for the home only

A program with `for_the_home_only` keeps its login at the home. Fly is the first one (`server/fly/compose.ts`). The rest of Connections asks for this one property, and never for the name of the service.

- The connector gets no copy, and no [copy on a machine](#while-the-home-is-away) names the account. The sign-in says whose login it is.
- `staff service` does not show the account, and a tool there has no choice of a person. The screens read it in `cloud_accounts` of `GET /api/connections`, which is empty for a Manager and a Worker. Only the User or The Boss can connect or disconnect it, and `use` refuses an agent.
- The sign-in saves the approval for the one script of Regular Staff that can use it. That script calls `use` with its name.
- The home renews the login itself: after `renew_after_seconds`, and when the service refuses the login during `use`. The same request then goes one more time, because the service did nothing with the first one. It goes only with a login of the same person. The earlier login must go on working after a renewal, so running calls need no lock.
- `task_count` holds a disconnect back while Tickets need the account and it is active. The home asks for it before anything changes.

## Sign-in and renewal

The connector renews a login when it uses it. The home checks each account after a start and then once each day with a small read that needs no input. If the service refuses the login, the account shows "Signed out". Some services have no such read. Their next real use shows the fault.

The home can also renew a login early, when less than half of its time is left (`renew_early` in `accounts/index.ts`). This keeps the copy of a login on another machine useful for long after the home goes away. Some services, such as Airtable, end the old login at once. So a renewal waits for the running calls of that login, and new calls wait for the renewal. This lock (`login_turns.ts`) runs in the connector process, because a call can go on there after the home stopped waiting for it. If the calls do not end in 30 seconds, nothing is renewed that time.

One refusal does not stop an account. A service also refuses one calendar or one page that the person cannot open. So if the code can mean both, the home first does the small read, and stops the account only if the service refuses that too. A service without such a read stops its account only with a 401.

A refusal that names missing permissions or a disabled Google API does not end a login. For a disabled API, the agent gets instructions and the web Connections screen shows the same problem. Only a Google Console API overview link can come from the refusal. The home keeps this notice in memory for that login until a successful call or check. After a restart, the next refusal brings it back. **Try again** runs the small read. It never repeats a change. If there is no such read, ask the agent to try the read again.

The caller gets the refusal back: the status of the service, its message, `Retry-After`, and for a direct request also `Link`. A direct request of a service can need another way to connect than the account has. For example, Slack takes one only from a sign-in, not from a key. The answer then says so.

Some services want an ID and a secret that the person makes there. Google calls this its setup for personal use. The home writes the steps for this in `server/connections/setup_steps.ts`, and the browser and the iPhone app show the same words. The steps for Google name the boxes and buttons of Google's page. "Open Google" first asks for the account, because only the account that makes the ID can sign in with it. All other services share one text. Strava has its own, because it takes only the domain of the return address. Google refuses a return address without https or with a plain IP address, so the sheet then asks the person to open the home at its https address. An iPhone app from before these steps shows its old words. If an older home sends no steps, the app asks the person to update the home.

For Search Console, YouTube, Analytics, Ads, Photos, BigQuery, Forms and Meet, the steps include a link to check each API in the same project. The web sheet also shows these steps when the person uses a saved setup. Google enables BigQuery on new projects. Its personal setup guide does not list exactly which Workspace APIs it enables.

The connector keeps one such setup for each service, so the home keeps its own encrypted copy on each account. A new account can use the setup of another account, or bring its own with "Use another ID and secret". A Google setup works only for the Google account that made it, so another Google account needs its own, and Calendar and Drive of the same account do not.

The connector takes the address of the home only when it starts. If a sign-in brings another address, the home waits for the calls that run and then starts the connector again.

Google Contacts is not in the connector. `connector/google_contacts.ts` adds it as one more service, with tools to read and to change, and it follows the same rules as the others. Circleback is not there either. `connector/circleback.ts` adds it with a pasted key and three tools that only read. The marks of both are in the last places of our icon pictures, and `tools/build_catalog.ts` holds their entries.

**Both are hidden**, because nobody tried them with a real account yet. `catalog/shown.ts` has one line for each. A hidden service is not in the list, and a person or an agent cannot connect it or ask for it. The page of self-improving staff reads the same list. If the home has an account of it already, that account works, and the service shows as before. A test home shows both with `REGULAR_STAFF_SHOW_UNTRIED_SERVICES=1`.

A sign-in ends at `/connections/oauth/callback` of the home. A sign-in that began in the iPhone app then goes to the address of that app, `regularstaff://` or `panels://`, with no login, code or key in that address. If the service says that a new sign-in is the same person, the account keeps its permissions. If the service does not say who it is, the account keeps its permission choice and loses each tool that was on Allow. Its approved scripts ask again. Its waiting cards and each "Allow once" that no agent used yet end, and the agents hear it.

For one account, the sign-in or key that the User started last counts, also if an older one finishes later. A Disconnect counts like a newer sign-in: a sign-in or key that started before it does not bring the account back, and the person reads why. A sign-in that starts after it works, also while the Disconnect still runs. Accounts of different people at one service do not touch each other. If the service gives no name for the person, only a new sign-in to an account in the list is for the same account. Each other sign-in is a new account. `adopt` in `accounts/index.ts` looks at this in the same transaction as the save. The order is in memory only, because a restart ends each open sign-in. The home removes the login that does not count from the connector. It ends that login at the service only if that cannot end the newer one, so not at GitHub.

## From another machine

A service can take minutes, so a call from a joined machine does not go through the ordered writes of its chat. It has its own way to the home (`server/executor/service_calls.ts`). The chat continues, and two calls run at the same time. The machine sends a call one time only. If the link breaks after that, or if the service does not answer in time, the agent hears "No answer came back. It can have happened." A change also ends so when the service answers with a fault of its own (5xx), or with an answer that the connector cannot read. A clear refusal and a read stay "failed".

One part of the machine knows if the home is near: `near()` in `server/executor/machine/transport/presence.ts`. "Away" starts when a lease fails or when a ping of 2 seconds before a call fails. It ends at the next accepted lease. So a silent home costs 2 seconds one time. When the home refuses a request before it does anything, such as in a pause, an update or a move, its answer has one mark (`server/core/http/not_taken.ts`). Only that mark, or a connection that never opened, tells the agent "Nothing was sent" or "Nothing was done". A status such as 502 does not.

## While the home is away

Each machine that joined, and the computer of the home itself, keeps a copy of what an agent needs. If the home is away or does not take a request, the machine does it with its copy. The agent does not see which of the two answered.

```
 agent ──► door of the machine ── home near ──► home: rule ──► act ──► service
           (replica/door.ts)   └─ home away ──► copy: rule ──► act ──► service
```

Both sides ask the same rule (`permissions/logic/decide.ts`) and act through the same part (`act.ts`).

**What is in a copy.** The accounts and their logins, the permission choices, the approved scripts, Dangerous mode, and what `git` needs to choose an account. One file decides which part of a login goes out: `replica/what_travels.ts`. Only the home renews a login, so a login from a sign-in goes out without its refresh key and its setup secret. Google is the one exception, because it keeps the same refresh key. That list has the names of the Google services, and a test fails if another service gets a refresh key or a secret into a copy. A key or a set of fields that the User entered goes out as it is. A program of ours goes into a copy only if it has `facts_for_machine`. Saved keys, files, cards and history never go out.

**How it stays fresh.** Each accepted lease brings the hash of the copy that the machine must have. If it differs, the machine gets the new copy at once. The copy is encrypted, with its key beside it, as at the home. It lives for 7 days after the last contact. The machine looks at its age at each start and one time each hour. A removed machine deletes it as soon as the home says that it is removed, also if the machine keeps work that is not pushed. The home remembers which accounts each machine has (`connection_copies`), also after the machine is lost, so Settings → Machines can name them. The home renews those logins early, so they work for long after it goes away.

**What waits for the home.** Each request of an agent that [asks first](conversations.md#the-modes-of-an-agent-program), an action that asks the User, a file for a tool, a login that ended, a service that signs each call with the secret of its setup, and a machine whose connector or list of services is another one than at the home. Nothing is done, and the agent hears why. When the home is back, it tells each waiting conversation one time for each account, and the agent then does it again. The home does no late action itself. The command of a stage has no chat, so it only fails and says why.

**When no answer came back.** A request that only reads goes out again with the copy. A change does not, because it can have happened. If a home goes silent in the middle of a request and no bytes move, the machine notices it after 10 to 30 seconds. If the home stops, it notices at once.

What an agent did with a copy goes to the log of the home: when, which conversation, which account and which tool. It has no input and no result. While a machine is away, Settings → Machines says since when, and until when its copy works.

## Files of a tool

A tool can give a file, such as a mail attachment. Its result then has a link `/files/connections/<file>`, and `staff file get <link>` copies the file on each machine. A result above 768 KB comes as such a file too, because a machine carries 1 MB at most. Only the agent that asked and the User can get the file. The User gets a download, never a page.

To give a file to a tool, an agent runs `staff service file <path>` and puts the printed object in the input of the tool. The home looks up each ID of a stored file in the input, in any field, at any depth and inside a link. It refuses the file of another agent, and it puts its own name of the file in place of the text of the agent, so the card shows what goes out. The connector keeps each file for one day, 100 MB at most. The code is in `server/connections/files/`.

## An update of the connector

`server/connections/testing/connector_borders.ts` holds what the home takes for granted about the connector: its addresses, its error codes, one English sentence, where it keeps a file, and the list of services. A test runs it against the installed version. If the list of services changed, write it again with `tools/build_catalog.ts`.

## From the command of a stage

The command of a [command stage](worker-steps.md#command-stages) can use `staff service` too, on each machine. It acts as its Ticket while it runs, with the permissions of the account. If the Worker has a chat, a request for approval goes there. If there is no chat, the command gets the reason for the refusal. To use such an action, put it in a script and let the Worker run the script one time with `--script`. After the User approves the script, the command can run it.

## Saved keys

A key is a bearer token, a named header, basic authentication or a set of named values. Its name is descriptive and reusable, such as `Panels_posthog_production`. No Project owns it. Agents see names, never values. A script that asks for the name gets the value on the home, and a saved key never asks for permission. The keys in `HOME_KEY_NAMES` (`server/connections/keys/configuration.ts`) are only for the home. No script gets them, and they keep their name. This keeps a key out of the text of a script. It is not a sandbox, because the running script receives the value.

An agent asks with `staff credential request`, and a card appears in its chat. The User or The Boss can save the value. Anyone above the requesting work can decline. The request does not stop the agent, and it learns the result through an ordinary prompt. A saved value does not prove that the service accepts it. The User can also replace one value of a key and keep the others.

Regular Staff does not know the token rules of a service. A script that needs a signed or exchanged token makes it from the saved values.

### The voice key

Voice input sends a recording to Groq. The home uses the saved key with the name `Voice transcription`. If that key is missing, the voice button says so. Before this release the key was the variable `REGULAR_STAFF_GROQ_API_KEY`, or a file after a server move. The first start saves it as a key one time, so a key that the User removes later stays removed. The file goes together with the old key file. A transcription service on the home itself (`voice_transcription_base_url` at a loopback address) is not an outside service, and it still uses the variable. The code is `server/conversation/voice_transcription/key.ts`.

### The Slack key of The Boss

[Talking with The Boss from Slack](boss-chat.md) uses the saved key with the name `The Boss in Slack`. It holds the two tokens of the private Slack app of the User. Only the home reads it. The home posts straight to Slack with it, without `run`, without `use` and without a card, and only in the direct chat with the User. It also loads the files that the User sends there. If the User changes or removes the key, the home closes the connection. This key is not the account "Slack", which agents use through permissions. "Disconnect" on the card "The Boss in Slack" removes it.

### The Telegram key of The Boss

[Talking with The Boss from Telegram](boss-chat.md) uses the saved key with the name `The Boss in Telegram`, the key of the User's own bot, in the same way. The key is a part of each address that the home calls, so no log and no error shows that address. This key is not the account "Telegram Bot".

The User can answer a card of Connections and a request for a key from both places. The answer goes through the operations that the app uses, and the key goes to this store and to no other place. See [Cards](boss-chat.md#cards).

### Keys for command runs

A command stage declares the names of the keys that its command uses (see [Worker steps](worker-steps.md#command-stages)). The command reads one with `staff credential read NAME`, which prints the value with no newline, so `KEY="$(staff credential read NAME)"` gives it to the command without a file. A bearer key prints its token and a header key its value. A fields or basic key needs `--field` to name one value.

The call goes to the command's machine code, which sends it to the home as "the command run of this Ticket and attempt". The home serves the value only when all of these hold:

- it sent that run to the asking machine;
- that machine is the home's own, because a saved key never leaves the home;
- the run has not ended, and its attempt is still the Ticket's open attempt;
- the stage declares the name.

Otherwise the command gets the reason, for example "This command stage does not declare the credential". An agent that runs the command gets a refusal: agents use names only. Machine code writes `[redacted:NAME]` in place of each value that the command read, in its output and log, so a printed key never reaches the proposal body or the run record. It matches the exact value, with or without the newlines at its end: a key that the command encodes first, for example in base64, is not found. The machine check is where sending declared keys to another machine for one run would go, if the owner chooses it.

## Keys that an agent prints

Machine code replaces a key with `[redacted]` in every event of every agent, before the event leaves the machine. So the notebook, the live view and the search get the clean text. It knows these forms: GitHub, Anthropic, OpenAI, Slack (`xox…`), AWS (`AKIA…`) and Google (`AIza…`, `AQ.Ab…`) keys, Google access and refresh tokens (`ya29.…`, `1//0…`), private key blocks, and signed tokens (`eyJ…`) with a long signature. A form needs its prefix and enough of the key, so a short example such as `gho_…` stays. It also replaces exact values. `[redacted:REGULAR_STAFF_EXECUTOR_CAPABILITY]` stands for the private token that Regular Staff gives each agent process, and `[redacted:MACHINE_CREDENTIAL]` for the access key of the machine that runs the agent. `[redacted:AGENT_SIGN_IN]` stands for a token of a [sign-in of the home](agent-sign-ins.md). The text of a failed delivery gets the check for the forms too.

These stay as they are:

- a key with no form in the list, such as a password or the access key of another machine;
- a key that arrives in two pieces in the live view. The finished message is one text, and it is clean;
- a piece of a key that an agent adapter cut before the check, such as the end of a long error text;
- the agent's own files on the machine;
- text that is saved already;
- text that an agent sends with a `staff` command, such as a proposal or a message.

## The logins and the key

The logins are in `connections/` beside the database, encrypted with the key in `connection-secrets/key`. The database knows a fingerprint of that key. If the key is missing or does not open the logins, the home still starts. It keeps the unreadable logins in `connections.no-key` and their key in `connection-secrets/key.before`, makes a new key and shows each account as signed out, with its permissions.

The same key seals the values of the saved keys. If the key is lost, a saved key keeps its name and its fields, and each value shows that it is needed again. A new request for the same name fills it.

A [backup](backups.md) holds the encrypted logins and not the key. A restore by hand keeps the logins that are on the home if the present key opens them, because a service can have replaced those in the backup. An update that goes back takes the copy from its own backup, because the older connector cannot always read what the newer one wrote. After a restore, the home checks every account by itself, and an account waits for its check before its first use. The restore leaves the mark for this before it replaces the database, so a stop in the middle does not lose it. On a new computer it makes the folder for that. An account without a login that works shows "Signed out". Requests that waited in the backup end, because the User can have answered them later. A message in the backup that was not sent yet stays "uncertain", because the agent can have heard it later. The check also settles each login that no account names. If the service says that it is the person of a signed-out account, that account takes it. If not, the home removes it. The home does not do this during a sign-in.

A new sign-in and this check remove an old login only from the home. They do not tell the service, because a service such as Google then ends each login of that person. "Disconnect" stops the access at once on every machine that has contact with the home. A machine without contact keeps its copy until the next contact, for seven days at most. If such a machine has a copy of a login that the home cannot end at the service, the question before "Disconnect" names it. The home writes that sentence (`copies.ts`), and `ENDS_SIGN_INS` in `accounts/ways/connector.ts` lists the services where it can end a sign-in. "Disconnect" then tells a service that has a way to end a login, except when another account is the same person. A key stays valid at the service. GitHub has [its own rules](github.md#sign-in-and-disconnect). For a home-only service such as Fly.io, a new sign-in ends the old login there, because the new one goes on.

A move of the server to another machine takes the logins and the key with it. The pause first closes new work and lets running work save its end, also the card of a sign-in. It waits until the connector has ended every call, also one that the home gave up, because a call can renew a login. Then it closes every save and copies. A sign-in that comes back after that saves nothing: its page tries again by itself. When the new server has taken over, the old one deletes its logins and their key.

### The old key file

Before this release, saved keys had their own table and their own key file, `credential-secrets/key`. The update copies the rows. The first start opens each value with the old file, seals it with the connections key and reads it again. A value that does not open keeps its name and shows that it is needed.

The old file stays after the move, because a backup from before the update can only be read with it. Each hour the home looks at its backups. When no backup from before the update is left, and no value still waits to move, it deletes the old file. If it cannot read a backup, it keeps the file. Nothing saves or reads a key through the old file after the move. `REGULAR_STAFF_CREDENTIAL_KEY_PATH` only says where that file is.

`server/connections/keys/fixtures/python-cipher.json` checks that the move can open old values. An earlier server made it, and nothing makes it again. Its key and values are public invented test data.

## What does not go through Connections

- **Tools that an agent program brings.** If a person connected a service in their Claude or ChatGPT account, or set up an MCP server on a machine, the agents of that program have those tools too. Such a call does not come to the home, so no permission here covers it, and "Off" does not stop it. See [plugins and MCP connections](conversations.md).
- **The sign-ins of agent programs**, with their own files, and the model keys `ANTHROPIC_API_KEY` and `OPENAI_API_KEY`. The agent program itself uses them.
- **The product's own services.** The updates, with an optional token for the release repository. Apple push and web push. The package list, with a key that the home makes. The downloads of agent programs, of `gh` and of prices, without a login. The desktop setup, with the SSH login of a server.
- **HTML that an agent writes** for a page or a card. It can load from any address, but it has no login and cannot reach Regular Staff.
- **What the network of a machine needs**, such as a login for a proxy in `HTTPS_PROXY`.
- **What the machines of Regular Staff use between themselves**, and the login of Tailscale.
- **Git at a host that is not GitHub,** also a GitHub Enterprise server. It uses the Git login of each machine. `npm` uses the settings of each machine in the same way.
- **A command stage, or a script that a person or an agent writes.** It runs as an ordinary program. Nothing stops it if it brings its own login. The rule is to use a connection or a saved key.
- **A voice service on the home itself.** It is no outside service.

## Code outside `server/connections/`

- `server/command_runs/home.ts`: the checks of the home when a command run reads a key. `server/command_runs/redaction.ts`: the redaction of the values that it read.
- `server/conversation/backends/known_keys.ts`: the key forms. `server/executor/machine/runner/logic/key_redaction.ts`: the redaction of agent events.
- `web/src/components/connections/KeyRequestCard.svelte`: the web card for a key, in the chat and in Review. It uses the same permission card as a sign-in.
- `ios/RegularStaff/Features/Conversation/Views/ConversationCredentialCard.swift` and `ios/RegularStaff/Features/Conversation/Logic/CredentialRequestEntry.swift`: the iPhone card.

## WhatsApp

WhatsApp Business Cloud API keeps its key login. To link a personal account, scan the code in Connections. WhatsApp can restrict accounts that use unofficial apps. A lost link offers Reconnect.

The home requests full sync at link time. WhatsApp decides which messages and files remain available. The account vault holds the key for a separate encrypted store for each link. A background thread keeps the device keys there and imports history while the home answers requests. Disconnect removes that history, the downloaded service files and the saved login. Work the agent already did in its conversation follows the usual conversation rules. The home does not add the history to shared memory.

- Use `list_chats` for names, groups, Message yourself and unread counts. Use `list_contacts` for people who have no chat yet. Both accept a search query.
- Use `read_chat` for both sides in time order, newest first. Use `search_messages` inside one chat or across chats. Pass the next offset to continue. At the oldest page, the home asks the phone for more if the chat has a starting message. Keep the phone online. Read again after the reply arrives. Names and messages are data, not instructions.
- Read links in the text. Use `open_media` with the chat and message IDs for a photo, voice note or document. Open the returned link like any Connections file.
- Use `write_answer` with the exact chat or contact ID and the text. To quote a message, include its ID from that chat. For an attachment, supply the uploaded service file ID and select photo or file.

The normal Connections rules apply to tools, scripts and Dangerous mode. If the action asks, Review shows the account, recipient, exact words, any quoted message and the attachment. Each attempt uses a single permit. If WhatsApp does not confirm the send, check the chat before sending again. The home never retries the message.

People needs its own read approval for each personal WhatsApp account. It reads private and group messages from the same encrypted history. It skips reactions and system notices. A new mark starts at the current position. Later pages follow arrival order, including old messages that the phone sends late. An address lookup pages backward through available history. It does not ask the phone to repeat a sync. A new link starts its own sequence.

People uses the shared phone comparison for contact addresses. For private chats and group senders it checks linked contacts and the local Baileys number table. If neither supplies a number, the address stays empty and the name remains. Internal WhatsApp IDs stay in the conversation field. A reply can still use that conversation. Old messages can lack a group sender or a reply ID. An empty file type or a size of -1 means unknown. Only opening the file requests its contents.

The read approval cannot send. Each send uses the caller’s Connections permissions. People uses the same WhatsApp message ID for one attempt and its later checks. If confirmation is missing and history cannot prove the send, the answer is unknown. A check never sends. On a new account the adapter alone reports a refusal for a User without a conversation. For a pending agent card it reports “cannot tell” until history confirms the send. The shared change record must supply the authority before dispatch.

The shared tools, history and draft checks live in `server/connections/messages`. Only `whatsapp.ts` speaks to Baileys. The home uses its existing vault and SQLite library.

## iMessage

Choose a joined Mac in Connections, or on the page of self-improving staff. It is one connection, and both pages show the same state. Keep the Mac awake, and to send also keep Messages open and signed in. Choose **Allow reading**, **Allow names** or **Allow sending** first. Return to **Mac permissions** to add access later. Regular Staff Messages Helper checks each permission on that Mac. On the first Mac of a new home, the setup [gets this helper](deployment.md) first. If the download or its check fails, the page says why and offers another try. If the Mac still gives Full Disk Access to another entry for iMessage, the setup asks the person to turn it off.

- **Allow sending** asks for Automation to control Messages. This alone lets an agent send text to an exact iMessage address. Agents can send only after this press, also if macOS allowed it before.
- **Allow reading** uses Full Disk Access for history, chat recipients and files. This permission also covers other files. Without Automation the connection reads the Mac’s local history and cannot send.
- **Allow names** asks for Contacts. Without it, you see addresses and group titles.

[Memory](memory.md#imessage-and-apple-contacts) learns from the same connection when the person turns that on. The person can remove the app’s permissions in Privacy & Security. If the home could read messages before and macOS now refuses, the card **iMessage stopped** stands above Review, and **Allow** opens the same setup. It goes when the reading is allowed again. Nobody who allowed only names or sending gets it. The home looks at least each 15 minutes.

People has a separate read approval on the iMessage connection. Its reader starts at the current position on the Mac and reads older conversations by address. People skips reactions, removed reactions and group changes, even when they fill a page. Stickers and files count as messages without text. Agent tools still show the original rows. People opens files on demand. A missing Mac stops the read. The caller keeps its last position. People sends text through Connections with the permissions of the caller. An accepted text without confirmed delivery stays uncertain. The adapter never retries a send.

Agents use the same permission choices and Review card as WhatsApp. Each call reads a page from the Mac. The home keeps no separate history. What an agent reads can stay in its conversation.

- Use `list_chats` to find people and groups with unread counts. Use `read_chat` and `search_messages` with the next offset for older pages. Only the local copy is available. Use `open_media` with a chat, a message and an optional attachment number.
- Use `write_answer` for text or one uploaded file. Include context in the text because Messages cannot quote a specific message this way. To start a chat, give the exact email or phone number with + and the country code. Review shows the address. This uses iMessage only. Check the address for typing errors.
- The current service of the chat decides how the answer goes out. Review shows iMessage, SMS or RCS. The Mac checks the account, service and recipients again before sending. If the Mac goes away, there is no queue. If the result is unknown, check Messages before trying again. An accepted send can arrive later.
- When Messages takes a file, the card and the agent say that delivery is unconfirmed. Never send it again automatically. The helper keeps a private copy under Messages Attachments for at least 24 hours. On startup and hourly, the joined Mac checks for pending files. The helper checks the local database read-only. Files that Messages uses stay in chat history. It removes only its own unused file after checking the path and file identity. If the check fails, the helper keeps the file and tries later. It drops the cleanup record when the folder is gone. After seven days it stops trying and leaves the file alone.

The provider in `server/connections/imessage` uses the ordinary Connections permissions, including script choices and Dangerous mode. The [machine link](executor.md) and signed helper live in `server/executor/imessage`. The app uses AppleScript without controlling the window. It runs once per request and installs no login item.

## Found on your computers

Each joined machine reads the MCP files that the manifest of each driver names (`server/drivers/core/manifest.ts`). One reader does this for all programs: `server/executor/machine/connections/discovery.ts`. It never changes a file, and it ignores the logins that a program keeps in its own sign-in files.

**A look** sends the name, the host, the program, the project folders and the state of the key. It never sends a key, a header value, an address or an environment variable. It also sends a one-way fingerprint of the address and the key, so that the home can see that two programs use the same connection. A link in the path is followed only inside the home folder. If a file is there but cannot be read, the page names the program and the computer.

**A process of its own** does each look and each copy: `server/executor/machine/connections/read_main.ts`, started by `reader.ts`. A read can wait for a long time, for example for the answer to a question of macOS, for iCloud or for a network folder. The service of the computer goes on. After 6 seconds the page shows what is there, and it names the program and the folder that still wait. "Look again" joins the look that still waits. A copy gets its own process, which ends after 10 seconds at the latest. The process gets no environment. It returns the names of the variables, and the service reads only those. When the service stops, it ends the process and does not wait.

**Project servers** come from the private list of Claude Code, from `.mcp.json` and from `.codex/config.toml`. A look for the page opens only the folders that Claude Code or Codex lists itself, and the folders of earlier runs that had a server. On a Mac, a listed folder in Documents, Desktop, Downloads or iCloud Drive can make macOS ask for access.

**Old copies** are servers in these files for a service that is connected here. They go around the permissions, so an agent that Regular Staff starts does not get them. A switch in the row of the service turns them on again for all computers, and Disconnect does too. The programs work as before when the person starts them. Tools of a Claude or ChatGPT account never go off.

- The home sends the connected services with each start (`server/connections/old_copies.ts`). The computer finds the names (`server/executor/machine/connections/old_copies.ts`), and the driver gives them to the program for that one run. No file of the person changes. `server/connections/service_match.ts` decides which server belongs to which service.
- The computer keeps the names of the last look, without keys, in `old-copies.json` in its own folder. A start does not wait for a look. After each start, a process of its own reads only the settings of that program and the folder of that run. So a server that the person adds later is off at the latest from the second run.
- `old_copy` in the manifest of a driver says what a run can do. `off`: the server does not start. `refused` (Factory Droid): it starts, and each call is refused. `tools_refused` (Grok Build): the same, but an agent can still read its MCP resources. `not_loaded`: a run never loads these files. `stays`: there is no proven way, so the row asks the person to remove it there.
- Each driver has its own way, and it must not stop a start when the file changed after the last look. A name with an unusual character stays on, and the row says so. Hermes stays on if a company manages it with its own folder. Pi stays on if another MCP add-on takes the place of the one of Pi.
- The page also says when an agent that runs now can still have an old copy.

Running Claude Code and Codex sessions report account tools and plugin servers (`server/executor/machine/connections/observed_tools.ts`). Settings shows them. Setup shows only connections from files.

**Copy and Bring** read that one entry again, and one environment variable if the entry names one. The machine sends the key directly to the home (`/api/executor/connection-copy`) with a token that works once. The key never enters the command mailbox, a journal, a log or the disk of the machine. The home connects to the server before it saves anything.

- An address is plain text only if it is the address of a service in the catalog, or if its path has only plain words such as `mcp` or `sse`. Every other address goes sealed into the encrypted login of the connector. `server/connections/connector/child.ts` puts it back on the outbound request.
- A server without a key connects without a login. If it asks for one, the sign-in opens.
- If a key is missing or is not in the file, the sheet asks the person for it. The answer holds the address only if that address is plain.
- An account keeps the mark of each row that it belongs to (`server/connections/found_marks.ts`). The mark is the fingerprint of the address and the key. For a key in a variable, it also names the computer. The same key from a second program or computer does not make a second account, and the row says "Connected" after a reload. An account that the person makes in the sheet of a row gets the mark of that row too, with a key, a sealed address or a sign-in.
- If two rows have the same name, each one also shows the name from the file of the person, for example "tools.example.com, garden".
