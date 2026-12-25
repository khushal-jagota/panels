# Notifications

A notification is a phone or desktop push for a kind of attention the owner selected, sent at the moment that attention newly becomes true. Notifications exist so the owner can see when something needs attention while Regular Staff is closed.

## What it is made of

- **Subjects.** Tickets, the Chief, Managers, and Regular Staff itself (for the stall alarm). Preferences are per subject class: all Managers share one switch per kind,  A Chief preference never changes the matching Ticket preference.
- **Attention flags.** Each subject can have an unread message, an open question, or a failure. Tickets also track Paired stages and approvals. An available Paired stage keeps its alert unless the Chief or a Manager holds its proposal for review. That handoff also stops queued Paired alerts. Only proposals that await the owner's decision trigger approval alerts.
- **Edges.** A flag flipping from false to true is an edge. An [urgent message](#urgent-messages) is an edge also while an older message is unread. Apart from the Regular Staff alarms below and a [refused iPhone reply](#native-ios-push), an edge is the only thing that can notify.
- **The policy.** One decision door that turns an edge into a push or drops it, according to the owner's preferences.
- **Devices.** Browsers use Web Push. The service worker checks links against the same destinations that the sender uses. Backup failures, update failures and stalls without a single Ticket keep their warning text and open Regular Staff home. The iPhone app uses APNs, [directly or through our service](#two-ways-to-an-iphone). The [desktop app](#desktop-app) uses a live stream.
- **Regular Staff alarms.** Regular Staff itself is a subject with two switches, Stalled work and Backup failed. The stall watchdog unit sends the first when work stops moving or the server's stall checker stops. A backup sends the second when its copy of the database fails SQLite's integrity check, in the nightly backup or the update snapshot. Both run outside the server, so they have no edge and do not pass the policy, but each reads its switch. Each also messages the Chief, when the server is up. See [Executor](executor.md) for the watchdog and [Backups](backups.md).
- **The settings section.** Notifications is a section of Settings. It renders the server's catalogue of choices and does not keep its own list.

```
 apply() change list ──► attention observer ─┐
 conversation event ──► conversation attention ┤
                                               ▼
                attention flag rises ──► edge (same transaction)
                                               │
                         commit ──► attention signal ──► delivery pass
                                               │
                                               ▼
                     policy (preferences) ──► drop
                                │
                                ▼
                  one delivery per enabled device ──► Web Push ──► service worker
                                │                  └──► APNs ──► iPhone app
                                └──► each open desktop stream ──► Mac app
```

## How it works

The writer records the flag and the edge in the same transaction as the change that caused them. A Ticket's flags follow the change list of the Ticket core: after each change through `apply()`, the attention observer works out the flags of every Ticket that the change named, with one rule. The start-up reconciliation uses the same rule. When a conversation publishes a new [status](conversations.md), the same transaction updates the flags of its Ticket, Manager or Chief.

A background pass later turns edges into deliveries, so several commits stay distinct even when one pass sends them. The pass wakes only after a commit that changed a flag, a Review skip, or a phone's Live Activity report, because only those can make a push due. A rolled-back write wakes nothing. A timer runs the pass every minute for retries. Each device gets its own delivery, retried with backoff. Deleting a Ticket or Manager deletes its notification rows in the same transaction, so the pass never scans for orphans. Start removes any left from before that rule. An expired subscription disables that device. Before each send, Regular Staff checks that the attention is still current and fresh. Stale deliveries expire without clearing the attention that they describe.

[Ticket rules](tickets.md) govern task alerts and queued delivery. Done and backlogged Tickets have no tasks. A blocker suspends assignment and approval. Open requests still qualify unless the Ticket's Manager is settled. Message and failure alerts still report events.

At startup, each conversation publishes its status first, and the flags then follow it. Neither step reads the full history. A flag that rises at startup takes the time of the newest event, so an old failure sends no late alert.

The flags are separate because the events are separate. Held as one flag, a message and an ask that arrived second would raise no edge and reach nobody. Questions and permission requests expire with their turn. A pending key request still needs an answer after the turn ends.

[Review](review.md) and “Needs an answer” both check the Chief’s current conversation for pending [key requests](connections.md#saved-keys). The switch controls only the alert, which contains no request details.

A message push names its sender and shows a short plain-text preview. An approval push names the Ticket and the stage that waits. Both native and browser push use these words. Notifications and Live Activity titles use link labels before text limits apply. Text limits preserve complete visible characters. The source write saves this context with its edge, so later messages or stage changes do not replace it. If context creation fails, the core write still commits and the alert uses generic text. A push also carries a link and one replacement tag per subject. A newer push replaces the older one on the device. The link opens the Ticket, Chief, or Manager it is about.

The browser and iPhone Settings change the same preferences. A failed save keeps the confirmed value and shows an error. On the iPhone the error and Try again take the place of that switch's description, so no row moves. A preference change affects future edges and does not replay the past.

Regular Staff can be installed from the browser. Pushes need HTTPS outside localhost, and on iPhone or iPad they work from the installed Home Screen app. The service worker handles pushes and tells the outbox when only one window is open. In a browser and on a computer it answers no page, and there is no offline copy. The app on a phone's Home Screen keeps one: see [Start with no connection](design.md#start-with-no-connection).

## Urgent messages

An agent marks a message to the User with `panels send-message --owner --urgent`. The rule is strict: use it only when something breaks or is lost while it waits for the User. The server refuses it for any other recipient, and the message event stores it.

One switch, Urgent messages, covers Tickets, Managers and the Chief. It works when the Message switches are off. Each urgent message raises its own edge, also while an older message is unread. The edge is a new generation of the same message flag, so one message makes one notification when both switches are on. If the switch is off, an urgent message acts as a normal message. An urgent message that arrives then does not notify later when the switch is turned on.

- **iPhone.** The push has the interruption level `time-sensitive`. To pass a Focus, the app also needs the Time Sensitive Notifications entitlement, which current builds do not have.
- **Browser.** The service worker sets `renotify`. Without it, a notification that replaces an older one from the same sender makes no new alert.
- **Mac app.** It shows an urgent message as it shows each other one. The Focus of the Mac decides.

## Decisions that shape it

- Only edges notify, apart from the Regular Staff alarms and a refused iPhone reply. A flag that stays true does not keep pushing, except for a new urgent message, and a correction never pushes.
- Every push of an edge passes the one policy door. Sources never call delivery. Delivery checks the retained attention flags.
- Push providers and the lock screen receive the bounded message preview. The full transcript, prompt, attachment contents, and text of asks stay in Regular Staff. System notification preview controls determine what the locked device displays.
- Preferences are by class, not by item, so a new Manager needs no setup.

## Code

- `server/notifications/`: flags and edges (`attention.ts`), the policy (`logic/policy.ts`), deliveries, preferences, Web Push, APNs, the Live Activity (`live_activity.ts`), and the desktop streams (`desktop_streams.ts`).
- `push_service/`: the service that passes locked notifications from other homes to Apple, and its runbook. It is not live yet.
- `ios/PanelsLiveActivity/`: the widget extension that draws the Lock Screen card and the Island.
- `server/notifications/service-worker.js`: the browser service worker.
- `web/src/components/settings/NotificationSettings.svelte`: the settings section.

_Last verified: 2026-12-25._


## Desktop app

The desktop app holds one live stream, `GET /api/notifications/desktop`, while it runs. The owner and Chief can open it. After the delivery pass decides an edge, every open stream gets the same title, preview, link and tag that the other paths get, if the attention is still current and fresh. The app's native side shows it through macOS, and a click opens the link in the app. Nothing is stored or retried for the desktop: a notification decided while no app is connected reaches the other devices only. See [The desktop app](desktop.md).

## Native iOS push

The native app uses Apple Push Notification service (APNs). Press and hold a message notification to reply after device authentication. The app saves that reply in its ordinary outbox, addressed to the original conversation. The outbox sends it again with the same identity until the server answers. The action can launch the app in the background without an extension. The system permits one bounded delivery attempt, and pending work resumes when the app next opens. The browser keeps its
existing Web Push path. Each path records delivery separately for the same attention
edge and notification preference. Native retries stop after five minutes or five attempts.
When home accepted such a reply and the agent refuses it later, home sends one push to the iPhone that sent it. The
app adds `notification_name`, the name on the alert that the owner answered, and home keeps it with the message. The
push says “Reply not delivered” with that name. It holds no reply text and no reason. Its identifier is the one that
the app gives its own alert, `reply-failed-<message>`. `GET /api/conversation/owner-sends/<message>` then says `refusal_has_push`,
and the app shows no alert of its own. The message row holds the state of the push, because this is no attention
flag. The delivery pass sends it and tries again each time it runs, for five minutes. A resend stops it. There is no
switch for it, and a message withdrawn without a reason sends nothing.
Native push for other homes is deferred. The stock app does not require the owner to provision Apple credentials.

For a [reply from a notification](../ios/NOTIFICATIONS.md), the iPhone checks the final result after acceptance for up to a day. A refusal shows a local alert unless the conversation is visible. A tap opens the original conversation. Waiting and unconfirmed replies stay quiet. If the app is suspended, the check resumes when it opens.

## Review Live Activity

The iPhone shows the Review cards that wait for Khushal on the Lock Screen and in the Dynamic Island. It uses the words of the Review summary, for example `3 to review.` and `2 new, 1 skipped.`, or `1 skipped.` and `Nothing new.` A tap opens Review. The server counts each card as Review does: a Ticket's proposal, each unread run and its ask are separate cards. A card is skipped while the shared Review skip for its Ticket or conversation holds it and it shows nothing newer. A skip on any device updates the activity once the skip reaches the server. A skip that waits on the phone shows after it is sent. Old app builds read only the total and show it as `3 to review.`

The server starts an activity only when Review has work and the phone reports that no earlier activity remains. It ends the activity when Review is empty. Before a replacement, it ends the old activity and waits for the phone to report removal. If the phone cannot report, the replacement waits. Old app builds receive no new activity until the new build reports. An unavailable Review queue causes no push.

The phone keeps the newest start generation and dismisses older activities. Ordered phone reports and guarded push results preserve newer state when tokens or network responses arrive late. Missing tokens and timeouts do not authorize another start. APNs acceptance does not prove delivery to the phone.

Apple requires an alert for each start. The start alert has no sound. iOS can show an alert or expanded activity, subject to presentation and settings. Successful replacements while work waits can produce about three or four start alerts per day. Dismissals and later restarts can add more, so there is no fixed daily maximum. No start means no start alert. Updates and ends carry no alert.

The server retains bounded, token-free history of push attempts and phone inventories. Authenticated owner access can inspect this history to distinguish APNs outcomes from phone reports.

## Two ways to an iPhone

Apple accepts a push for our app only with our Apple key, and that key must not go to other homes. A home without the
key sends through our notification service at `push.regularstaff.com`, and the service gives the push to Apple.

`iphone_push` in `GET /api/notifications/settings` tells the app which way this home has:

| Value | When | What the app registers |
| --- | --- | --- |
| `direct` | The home has an Apple key. | Its Apple token, as before. |
| `service` | The home has no key, and `push_service_url` is set. | An address at the service in `device_token`, and a `message_key`. |
| `off` | Neither, or the home has no canonical HTTPS address. | Nothing. |

`server/notifications/phone_sender.ts` is the one place that chooses the way. A phone with a message key goes through
the service, and each other phone goes directly to Apple. The server, the stall alarm, the backup alarm and the update
alarm all ask it. `read_phones` and `PHONE_COLUMNS` in `apns_data.ts` are the one way to read a phone.

**What the service sees.** The home locks the complete alert with the message key: title, text, home address, target
and reply. The service has no message key. It sees which phone, when, one of three sizes, and if the alert is urgent.
For a refused reply it also sees the random ID of the message. A Lock Screen card cannot be locked, so the service sees
its two numbers. The title of the newest item is not sent, and the Dynamic Island shows the numbers.
`logic/locked_alert.ts` holds the form, and `ios/PanelsTests/Fixtures/locked-alerts.json` holds examples that the home
and the app both test. A text that is too long is cut at a complete character.

**The answers of the service.**

| Code | An alert | A card |
| --- | --- | --- |
| `sent` | Done. | Done. |
| `gone` | The home removes the phone, unless it registered after the time that Apple names. | The home removes the token. |
| `limit` | Dropped. | Waits for `retry_after`. An end does not wait. |
| `unavailable`, or no answer | Tried again for five minutes. | Waits for `retry_after`, or one minute. |
| `bad_request` | Dropped, with a line in the log. | An update waits for the next change of Review. An end is not sent again. |

**The number of a card.** Each start has a number, `generation`, which is its time in milliseconds. The app shows only
the card with the highest one. The home, the service and the app refuse a number that is more than 24 hours ahead of
their own clock. After a report with such a number, the home starts no card until a report without it. Else the app
would end each new card at once.

**Turn it off.** Set `push_service_url: ''` in `data/config.yaml` of the home, or leave its value empty, and restart the server. Use this file and
not only the variable `PLAN_PUSH_SERVICE_URL` of the server. The stall watchdog and the backup run as jobs of their own,
and a variable of the server does not reach them. They all read the file. From then on the home sends nothing to the
service. It keeps the rows of its phones and makes no card attempts for them. If the setting comes back, their cards
continue. Browsers, the web app on the Home Screen and the Mac app do not use the service.

The setting moves with the home. Test mode has no service unless an address is set.

## Publisher configuration for iOS push

The native bundle `com.khushaljagota.panels` has Push Notifications enabled under
Blue Door Labs. Release signing requests production APNs.

The publisher’s live service reads these settings from `~/.config/panels/panels-live.env`.
Its launcher passes them to the server:

- `PLAN_APNS_KEY_PATH`: the private `.p8` key file, outside source control.
- `PLAN_APNS_KEY_ID`: the Apple key ID.
- `PLAN_APNS_TEAM_ID`: the Apple developer team ID.
- `PLAN_APNS_BUNDLE_IDS`: the allowed bundle IDs, separated by commas.

A [server move](executor.md#moving-the-server) takes the key and these settings to the new server. Its settings file
holds them as `apns_key_id`, `apns_team_id` and `apns_bundle_ids`, and the key is `secrets/apns-key.p8` in its data
folder. The registrations of the phones are in the database, so no phone registers again.

Use a canonical HTTPS origin and the configured Tailscale ingress. Device registration
requires the owner identity from that ingress. A token or client identity header is not
a login. `PUT /api/notifications/apns/devices` registers the device token, bundle ID, and
`development` or `production` environment, and the message key of a phone that uses the service. `DELETE` revokes the same registration even
after the operator removes the key. Tokens never appear in adapter logs.
The server also records which app installation registered a token or a browser push
subscription, from its client identity header. Remove on the Devices list deletes that
app's tokens and subscriptions, with their queued pushes and Live Activities, so its
notifications stop at once. A Mac app's open notification stream ends before its next
notification or keep-alive. A token or subscription from before this record names no app
until that iPhone or browser registers again, which it does each time it opens. Remove on
an iPhone therefore also deletes the tokens that name no app, and Remove on a browser the
subscriptions that name none.

When an iPhone changes to another home, it asks the old home to revoke its token. If the
old home is off, the iPhone says so once and asks again each time the app opens. Until the
old home answers, or removes the iPhone from its Devices list, its notifications can arrive.

For TestFlight, use an Apple developer membership, an App Store Connect app with the
matching bundle ID, push capability, and the production APNs environment. Release builds for physical iPhones enable server registration by default.
Debug and Simulator builds keep it disabled unless explicitly enabled.
The `.p8` key stays on the server. It does not belong in the app or its build inputs.
See [the native setup guide](../ios/NOTIFICATIONS.md) for private key setup, app settings, and the physical delivery check.

For the publisher’s native push check, deploy the server and install the signed TestFlight build separately.
Check native reads, an explicit owner action, foreground refresh, and conversation output.
Enable notifications, then trigger a permitted attention edge while the app is closed.
Check lock-screen delivery and the destination after a tap. A simulator injection does
not prove Apple delivery, signing, provisioning, or trusted access from the phone.
These physical-device checks need the owner and configured Apple credentials.
