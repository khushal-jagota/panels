# Khushal's decisions

Khushal owns Panels. This page holds what he decided about it, with the date. Only he adds or changes a decision. Everything else in this repository, code and text, is an agent's choice, and you can question it.

The lines dated 22 December are rules that agents wrote. He read them on that day and accepted them. The line about dividers is in the form that he asked for.

## Product

- **No picker offers “Default” as an option.** (July)

- **A home runs on any supported machine.** There is no intended home, and no special path for one kind of machine. A release that fails on any kind of home is broken. (25 and 30 November)
- **Panels is for many users.** Do not argue from "one user". (4 December)
- **No pins.** Panels holds no lists of models, model IDs, aliases or CLI versions. A new model or CLI version works without a Panels release. (11 November, 21 December)
- **An actor can do to a thing anything that the owner can do, if the thing is under that actor.** (15 December) Only the User can change the mode of an agent program, Dangerous mode and Dangerous mode for connections. Only the User can allow a new command that an agent added, except while Dangerous mode is on. (26 December)
- **The Boss can do what the User can do, except things that “allow” for him.** “I don't think you should be able to turn on dangerous mode or allow things for me.” “You should be able to do everything that isn't stupid. You should be able to turn on memory and like things like that.” (31 December)
- **Only the User or The Boss can turn a script back on after the User turned it off.** (25 December, The Boss since 31 December)
- **The Boss can change skills.** If a change can go against the User’s taste, The Boss must ask the User first. (26 December)
- **He presses Update himself.** One press covers the server, the machines and the Mac app. Agents never restart the server, and a release is his decision. (12 December)
- **Ticket titles have six words at most.** (3 December)
- **Every new workflow starts with a Brief.** (22 December)
- **Stages and approvals control the work record.** They do not limit what an agent process can touch. (22 December)
- **A Ticket's files go seven days after it ends**, even work that is on no remote. (22 December)
- **Ticket files reach the home on their own path**, not inside messages. (17 November)
- **Backups leave out uploads and Ticket files.** (22 December)
- **A message that possibly arrived is never sent again automatically.** (22 December)
- **Work never moves to another machine because its machine went silent.** (22 December)
- **Panels never copies an agent login between machines.** (22 December) A cloud computer is the exception: it gets the sign-in of its agent and the accounts on the Connections page, and they are deleted with it. (30 December)
- **Previews share the address of Panels**, so they show trusted content only. (22 December)

## Screens

- **All design goes through him.** (18 December)
- **The accent color means that a person is needed.** (22 December)
- **Do not overuse divider lines and borders.** Keep one where it is necessary. (22 December)
- **Every move uses one of three timings, and nothing bounces.** (22 December)
- **Focus** shows what he said and decided, and what agents say to him. Messages between agents stay out of it. A decision that he made with a note is in it. Its status words never name a tool or a command. (December)
- **On iPhone, Review opens on its summary.** A page opened from a card returns to that card. A move to another place and back shows the summary. An app that comes back is where he left it. (22 November)
- **On iPhone, work that fails to go through shows on the item itself**, with no banner. The app does not show the connection state. (22 November)
- **On iPhone, a saved copy shows at once**, and the answer of the server replaces it silently. (22 November)
- **On iPhone, a late answer to an ask becomes an ordinary message** in that conversation. (22 November)
- **On iPhone, proposal text is not edited before approval.** Send it back with a note instead. (22 November)
- **On iPhone, built-in iOS controls come first.** Make our own control only where it is needed, and then make it very good. (22 November)
- **On iPhone, a long press opens the same menus as on the desktop.** Keep previews off. (22 November and 21 December)
- **A refetch never steals focus, never wipes words that he is typing, and never moves the scroll position.** (July)
- **A permission ask always shows and waits.** No agent work refuses it because nobody watches. (25 July) Every question that a program asks in its mode waits for the User, except while Dangerous mode is on. Then Regular Staff says yes, and that yes ends with Dangerous mode. Hermes Agent drops its own question after one minute, and the card says so. (26 December)
- **When the app is not sure, it shows that something needs him.** Too many such marks are better than too few. (25 July)

## Work in this repository

- **Tests and checks use the machine's normal agent logins.** Never make separate logins, keys or credential homes.
- **Agents never take over his screen.** No visible windows and no sound. On a Mac, a headless Chromium starts with `--use-mock-keychain` and `--password-store=basic`. (12 November, 13 December)
- **Add a test only for a failure that no other test catches.** Keep the suite small. There is no fixed count. (2 January 2027)
- **Checks stay light while work goes on.** On Mac 1, he does not want full builds and full tests each time. The whole checks come later. (21 December)
- **Spikes never merge.** (29 November)
- **Tests that call the real tools of a vendor have their own place.** They are a different kind of check, and never a skipped test. (26 July)

## A fact behind the structure

This is not a decision. The server answers every request on one event loop, so slow work in one request holds up all others. See [The product](product.md).
