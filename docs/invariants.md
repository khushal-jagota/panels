# Khushal's decisions

Khushal owns Panels. This page holds what he decided about it, with the date. Only he adds or changes a decision. Everything else in this repository, code and text, is an agent's choice, and you can question it.

## Product

- **A home runs on any supported machine.** There is no intended home, and no special path for one kind of machine. A release that fails on any kind of home is broken. (25 and 30 November)
- **Panels is for many users.** Do not argue from "one user". (4 December)
- **No pins.** Panels holds no lists of models, model IDs, aliases or CLI versions. A new model or CLI version works without a Panels release. (11 November, 21 December)
- **An actor can do to a thing anything that the owner can do, if the thing is under that actor.** (15 December) One exception: only the User can change Dangerous mode. (22 December)
- **Skills change only when he approves the exact text.** (2 December)
- **He presses Update himself.** One press covers the server, the machines and the Mac app. Agents never restart the server, and a release is his decision. (12 December)
- **Ticket titles have six words at most.** (3 December)
- **No automatic "continue" prompt.** A Worker can have a good reason to stop.
- **Every new workflow starts with a Brief.** (22 December)
- **Stages and approvals control the work record.** They do not limit what an agent process can touch. (22 December)
- **A Ticket's files go seven days after it ends**, even work that is on no remote. (22 December)
- **Ticket files reach the home on their own path**, not inside messages. (17 November)
- **Backups leave out uploads and Ticket files.** (22 December)
- **A message that possibly arrived is never sent again automatically.** (22 December)
- **Work never moves to another machine because its machine went silent.** (22 December)
- **Panels never copies an agent login between machines.** (22 December)
- **Previews share the address of Panels**, so they show trusted content only. (22 December)

## Screens

- **All design goes through him.** (18 December)
- **The accent color means that a person is needed.** (22 December)
- **Do not overuse divider lines and borders.** Keep one where it is necessary. (22 December)
- **Every move uses one of three timings, and nothing bounces.** The iPhone app does not follow this yet. (22 December)
- **Focus** shows what he said and decided, and what agents say to him. Messages between agents stay out of it. A decision that he made with a note is in it. Its status words never name a tool or a command. (December)
- **An action in Review covers only what the card showed.** The top line names whose work is on the screen. Review shows no queued row.
- **On iPhone, Review opens on its summary.** A page opened from a card returns to that card. A move to another place and back shows the summary. An app that comes back is where he left it. (22 November)
- **On iPhone, work that fails to go through shows on the item itself**, with no banner. The app does not show the connection state. (22 November)
- **Manager avatars do not move on iPhone.**

## Work in this repository

- **Tests and checks use the machine's normal agent logins.** Never make separate logins, keys or credential homes.
- **Agents never take over his screen.** No visible windows and no sound. On a Mac, a headless Chromium starts with `--use-mock-keychain` and `--password-store=basic`. (12 November, 13 December)
- **Add a test only for a failure that no other test catches.** The number of tests rises only when The Boss approves it. (22 December)
- **Checks on one Ticket stay light.** Full suites run once, at the end of a batch. (21 December)
- **Spikes never merge.** (29 November)
