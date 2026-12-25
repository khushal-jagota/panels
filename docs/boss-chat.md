# Talking with The Boss from Slack and Telegram

The User can write to The Boss from another place, and the answer comes back there. There are two places, Slack and Telegram, and both can be connected. In Slack the User makes one private app and writes in its direct chat. In Telegram the User makes one bot and writes in its private chat. The home opens the connection itself, so it needs no public address. The message goes to the one conversation of The Boss, the same as from the app.

```
 Slack or ── message ──► its part ── take ──► shared part ── the door ──► The Boss
 Telegram                    │                     │                           │
   ▲                         │                     │                           │
   └──────── answer ─────────┘ ◄────── post ───────┘ ◄─── rows of the chat ────┘
```

## The parts

- **The shared part**, `server/boss_chat/`. It uses the same door as the app, knows a message that comes twice, and decides which rows go out. It closes each place while the home pauses and opens it again after that. One row for each place in the database holds how far the answers went.
- **The Slack part**, `server/boss_chat/slack/`. It holds the two tokens, the connection, the reading back after a break, the one-time code, the 👀 and the text form of Slack.
- **The Telegram part**, `server/boss_chat/telegram/`. It holds the key of the bot, the requests for new messages, the link with the one-time code, the 👀 and the text form of Telegram.
- **The cards in Settings, Connections**, `BossInSlack.svelte` and `BossInTelegram.svelte` in `web/src/components/connections/`. Each connects in two steps, shows the state and disconnects. `BossPlaceRow.svelte` holds what is the same.
- **Between them** there is only `server/boss_chat/place.ts`. Another place is a new folder with the same three functions. `settings_routes.ts` and `logic/answer_parts.ts` hold what the places share.

`server/core/server_services.ts` makes both parts and gives the same ones to the shared part and to the requests of Settings.

## What goes in

**Slack.** The home takes a message only from the one linked chat and only from the member who sent the code. It must be text that a person typed. A post of a program with a login of the User is not taken. 👀 on a message means that The Boss has it. If Slack fails at that moment, the 👀 can stay away although The Boss has the message. The web app shows "from Slack" under such a message. The iPhone app shows it only while the message waits in the queue. Edits and deletions in Slack change nothing.

**Telegram.** The home takes a text only from a private chat with the bot and only from the account that pressed Start with the one-time code. It drops all others without an answer. A forwarded text goes to The Boss with "Forwarded:" in front. The 👀, the mark in the app and edits work as for Slack. The home asks Telegram for new messages, and the next request confirms the last ones. So a message that the home did not save comes again.

The User cannot answer a card, change Settings or send a file from Slack or Telegram.

## What goes out

An answer goes to the place that the last message of the User before that answer came from. If that was the app, it stays in the app. What The Boss sends to the User goes out. If The Boss takes a message from a place, ends its turn normally, and after that message sent the User nothing and opened no card, its last text goes out. The working text of any other turn stays in the app. Short lines of the home also go out: the place is connected, a card waits, The Boss stopped with a problem, a message did not reach The Boss, the home does not know if a message reached The Boss, an answer could not be posted (Slack only), or the home was restored. If Telegram refuses the formatting of an answer, the home sends it as plain text. The app always has every message.

## Known limits

- **Telegram keeps a message for at most 24 hours.** If the home is off for longer, the message is lost and gets no 👀.
- **An answer can rarely be in Telegram two times.** A bot cannot read its chat, so after an unknown result the home posts again.
- **Telegram gives the messages of a bot to one program only.** If two homes use one bot, each message reaches only one of them.
- **A reply in a Slack thread is lost while the home is off.** After a break the home reads the main chat back, and Slack does not give the replies of a thread there. Such a reply gets no 👀.
- **A waiting message can be lost in a move with a reset.** If a message waits, The Boss moves to another machine and is reset before its next conversation starts, that message is lost.
- **An answer that The Boss only writes can stay in the app after a restart.** If the home starts a new turn to continue the work and The Boss does not send its answer, the place gets nothing. An answer that The Boss sends goes out.
- **A message can arrive after the home said that it does not know.** The home sends no second line about it. The answer can still come.
- After a restore by hand, the home takes nothing that the User wrote before the restore. It says so in each connected place.
- Whoever can use the Slack of the User can write to The Boss as the User. The owners of a company workspace can ask Slack for an export of the chat. An agent with the account "Slack" can read it.
- Whoever can use the Telegram account of the User can do the same, and Telegram does not show if a program wrote the message.
