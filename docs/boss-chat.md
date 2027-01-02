# Talking with The Boss from Slack and Telegram

The User can write to The Boss from another place, and the answer comes back there. There are two places, Slack and Telegram, and both can be connected. In Slack the User makes one private app and writes in its direct chat. In Telegram the User makes one bot and writes in its private chat. The home opens the connection itself, so it needs no public address. The message goes to the one conversation of The Boss, the same as from the app. All that the User can do with The Boss in the app works there too: answer cards, send files, stop the work, change the model. Only what the service cannot do stays in the app.

```
 Slack or ── message, file, press ─► its part ── take, press, command ─► shared part ── the door ─► The Boss
 Telegram                               │                                    │                        │
   ▲                                    │                                    │                        │
   └────────── answer, card ────────────┘ ◄────── post, show, change ────────┘ ◄── rows of the home ──┘
```

## The parts

- **The shared part**, `server/boss_chat/`. It uses the same doors as the app, knows a message that comes twice, and decides what goes out. It closes each place while the home pauses and opens it again after that. One row for each place in the database holds how far the answers went.
- **The cards**, `server/boss_chat/cards/`. `waiting.ts` holds the one choice of whose cards are shown (`SHOWN`). `kinds/` has one file for each kind of card: what it says, its buttons, its result, and the door that takes the answer. One row for each card holds its state, so a restart does not post it again.
- **The Slack part**, `server/boss_chat/slack/`. It holds the two tokens, the connection, the reading back after a break, the one-time code, the 👀, the files, and the text, the buttons and the forms of Slack.
- **The Telegram part**, `server/boss_chat/telegram/`. It holds the key of the bot, the requests for new messages, the link with the one-time code, the 👀, the files, and the text, the buttons and the questions of Telegram.
- **The cards in Settings, Connections**, `BossInSlack.svelte` and `BossInTelegram.svelte` in `web/src/components/connections/`. Each connects in two steps, shows the state and disconnects. `BossPlaceRow.svelte` holds what is the same.
- **Between them** there is only `server/boss_chat/place.ts`. It gives messages, files, cards and forms one shared shape. Another place is a new folder that draws and reads that shape. `settings_routes.ts` and `logic/answer_parts.ts` hold what the places share.

`server/core/server_services.ts` makes both parts and gives the same ones to the shared part and to the requests of Settings.

## What goes in

**Slack.** The home takes each message from the one linked chat that carries the login of the User. A message that a program posts with that login counts as the User's. So the one-time code can come from a program too. The home ignores its own posts. The web app shows "from Slack" under such a message. The iPhone app shows it only while the message waits in the queue.

**Telegram.** The home takes a message only from a private chat with the bot and only from the account that pressed Start with the one-time code. It drops all others without an answer. The home asks Telegram for new messages, and the next request confirms the last ones. So a message that the home did not save comes again.

**In both:**

- 👀 on a message means that The Boss has it. If the service fails at that moment, the 👀 can stay away although The Boss has the message.
- A forwarded message goes to The Boss with "Forwarded:" in front of its text.
- If the User changes a message that The Boss has, The Boss gets the new text with "Edited message:" in front. A preview of a link is not an edit. A deletion changes nothing.
- Pictures, documents, voice notes and films go to The Boss as from the app, also several at once and without a text. A voice note comes as a file, and as words if the home has the key for voice input.
- If a file is too large for the service, the home says so in the chat and does not take the message.

## Cards

Each question, Allow, Review, card of Connections and request for a key that waits for the User goes to the place where the User wrote last before it came. It does not matter which agent asks: The Boss, a Manager or a Worker. If the User wrote last in the app, the card stays in the app. The claims of the night come as a card too, and so does a message of a Worker or a Manager that asks the User something. A message asks something if its words have a question mark or if it has a live page.

- The card has the whole text. A long proposal comes in more than one message, and the buttons stand under the last one. Pictures come as pictures.
- An answer goes through the same door as in the app and counts as the User's. Slack opens a form when an answer needs words, a choice of several things or a file. Telegram asks one thing after the other, and the User replies to each question.
- After an answer from any place, the card shows the result and its buttons are gone. A second press changes nothing and says so.
- If cards wait already when the User starts to write from a place, one line says how many. Its button "Show them" posts them.
- A key that the User gives goes to the store of saved keys. In Telegram the message with the key stays in the chat.
- A page with live HTML comes as its words and a link. The User can write the answer to its form as words.
- A permission starts with the action, the account or reason, and a link to the agent that asks. The request follows as text. Each answer has its own button, including choices that the app puts in a menu. An approval for the current session reads “Allowed for this session.”
- A sign-in and the setup of cloud computers need the app. Their cards have “Connect in the app” or “Set up in the app” and “No”.

## Commands

In Slack the User writes `/boss` and a word, such as `/boss stop`. In Telegram the word alone is the command, such as `/stop`. `menu` shows what The Boss does now and has a button for each other thing. The list is in `server/boss_chat/logic/commands.ts`:

| Word | What it does |
| --- | --- |
| `menu` | Shows the state and all buttons |
| `stop` | Stops the present work |
| `new` | Starts a new conversation |
| `model` | Chooses the program, the account and the model of the next message |
| `waiting` | Shows each message that waits, with Steer, Send now, Edit and Remove |
| `queue` and words | Sends the words when the present work ends |
| `now` and words | Stops the present work and sends the words |
| `history` | Sends an earlier conversation as a file |
| `usage` | Shows how much of each account is left |
| `update` | Asks The Boss for a new recap |
| `dangerous` | Turns Dangerous mode on or off |
| `machine` | Moves The Boss to another machine |
| `look` | Changes the picture of The Boss |
| `commands` | Lists these words and the commands of the program |

A command of the program, such as `/compact`, goes to The Boss as a message.

## What goes out

An answer goes to the place that the last message of the User before that answer came from. If that was the app, it stays in the app. What The Boss sends to the User goes out. Files and pictures go out as files and pictures. If The Boss takes a message from a place, ends its turn normally, and after that message sent the User nothing, its last text goes out, also after the answer to a card. The working text of any other turn stays in the app. Short lines of the home also go out: the place is connected, The Boss stopped with a problem and why, an answer or a file could not be posted, or the home was restored. If a message did not reach The Boss, or the home does not know if it did, a card says so and has a button that sends it again. If Telegram refuses the formatting of an answer, the home sends it as plain text. The app always has every message.

## Known limits

- **Files.** A bot in Telegram can load at most 20 MB for each file. It can send at most 50 MB, and 10 MB as a picture, so a larger picture comes as a file. Slack has the limits of its workspace.
- **An app in Slack from before files and cards does not have their rights.** Then a line in the chat says so. Disconnect it in Settings, create the app again and connect that one.
- **In a form of Telegram, the User must reply to the question.** A message that is no reply goes to The Boss. A reply to a question, and a later change of that reply, belong to the form and never go to The Boss. While the form is open, the newest answer counts. After its end, a line says that it is over. The home keeps the answers of an open form sealed. If the home stops while it posts a question, a reply to that question still counts. If two open forms ask the same words then, the home cannot tell them apart, and a line asks the User to press the button again.
- **A form of Slack and Telegram asks for the reasoning beside the model.** If the model does not take that reasoning, a line says which ones it takes.
- **Telegram keeps a message for at most 24 hours.** If the home is off for longer, the message is lost and gets no 👀.
- **An answer can rarely be in Telegram two times.** A bot cannot read its chat, so after an unknown result the home posts again. A line that says that the home did not take a message can also come two times after a restart. A changed answer and a command such as `/stop` count one time, but a restart at that moment can lose the line about them.
- **Telegram gives the messages of a bot to one program only.** If two homes use one bot, each message reaches only one of them.
- **A reply in a Slack thread is lost while the home is off.** After a break the home reads the main chat back, and Slack does not give the replies of a thread there. Such a reply gets no 👀.
- **A waiting message can be lost in a move with a reset.** If a message waits, The Boss moves to another machine and is reset before its next conversation starts, that message is lost.
- **An answer that The Boss only writes can stay in the app after a restart.** If the home starts a new turn to continue the work and The Boss does not send its answer, the place gets nothing. An answer that The Boss sends goes out.
- **A message can arrive after the home said that it does not know.** Then the card says that The Boss got it.
- After a restore by hand, the home takes nothing that the User wrote before the restore. It says so in each connected place.
- Whoever can use the Slack of the User can write to The Boss as the User and answer an Allow card. This includes a program with the login of the User. A key that the User writes in a chat stays readable there. The owners of a company workspace can ask Slack for an export of the chat. An agent with the account "Slack" can read it.
- Whoever can use the Telegram account of the User can do the same.
