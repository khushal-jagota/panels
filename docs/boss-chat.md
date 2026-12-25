# Talking with The Boss from Slack

The User can write to The Boss from another place, and the answer comes back there. The first place is Slack. The User makes one private Slack app and writes in its direct chat. The home opens the connection to Slack, so it needs no public address. The message goes to the one conversation of The Boss, the same as from the app.

```
 Slack ── event ──► Slack part ── take ──► shared part ── the door ──► The Boss
   ▲                 │                     │                            │
   └──── answer ─────┘ ◄────── post ───────┘ ◄──── rows of the chat ────┘
```

## The parts

- **The shared part**, `server/boss_chat/`. It uses the same door as the app, knows a message that comes twice, and decides which rows go out. It closes each place while the home pauses and opens it again after that. One row for each place in the database holds how far the answers went.
- **The Slack part**, `server/boss_chat/slack/`. It holds the two tokens, the connection, the reading back after a break, the one-time code, the 👀 and the text form of Slack.
- **The card in Settings, Connections**, `web/src/components/connections/BossInSlack.svelte`. It connects in two steps, shows the state and disconnects.
- **Between them** there is only `server/boss_chat/place.ts`. A second place, such as Telegram, is a new folder with the same three functions.

`server/core/server_services.ts` makes the Slack part and gives the same one to the shared part and to the requests of Settings.

## What goes in

The home takes a message only from the one linked chat and only from the member who sent the code. It must be text that a person typed. A post of a program with a login of the User is not taken. 👀 on a message means that The Boss has it. If Slack fails at that moment, the 👀 can stay away although The Boss has the message. The web app shows "from Slack" under such a message. The iPhone app shows it only while the message waits in the queue. Edits and deletions in Slack change nothing.

The User cannot answer a card, change Settings or send a file from Slack.

## What goes out

An answer goes to Slack if the last message of the User before that answer came from Slack. What The Boss sends to the User goes out. If The Boss takes a message from Slack, ends its turn normally, and after that message sent the User nothing and opened no card, its last text goes out. The working text of any other turn stays in the app. Short lines of the home also go out: Slack is connected, a card waits, The Boss stopped with a problem, a message did not reach The Boss, the home does not know if a message reached The Boss, an answer could not be posted, or the home was restored. The app always has every message.

## Known limits

- **A reply in a thread is lost while the home is off.** After a break the home reads the main chat back, and Slack does not give the replies of a thread there. Such a reply gets no 👀.
- **A waiting message can be lost in a move with a reset.** If a message waits, The Boss moves to another machine and is reset before its next conversation starts, that message is lost.
- **An answer that The Boss only writes can stay in the app after a restart.** If the home starts a new turn to continue the work and The Boss does not send its answer, Slack gets nothing. An answer that The Boss sends goes out.
- **A message can arrive after the home said that it does not know.** The home sends no second line about it. The answer can still come.
- After a restore by hand, the home takes nothing that the User wrote before the restore. It says so in Slack.
- Whoever can use the Slack of the User can write to The Boss as the User. The owners of a company workspace can ask Slack for an export of the chat. An agent with the account "Slack" can read it.
