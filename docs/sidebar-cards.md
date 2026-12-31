# Sidebar cards on web and iPhone

Regular Staff shows one card above Review. At phone width, the browser shows it in the sidebar, which is a drawer. A red dot on the sidebar button says that Regular Staff cannot be reached. The iPhone app uses its sidebar. Connection and update covers take precedence over every card.

## Where Can’t reach appears

Show only one connection sign at a time.

- In the iPhone app, use the top banner from “iPhone offline screens say why” for Can’t reach. Never show a Can’t reach card in the sidebar. The drawer stays closed most of the time.
- On the Mac rail and in every web layout, including phone width, use the card for Can’t reach. The app on a phone's Home Screen also shows one line at the top of the page, because its sidebar is closed most of the time.

Update uses a card on all three platforms.

## Which card appears

Use the first applicable entry. Break ties in request order.

1. A problem, including a failed machine update.
2. A new version or a refresh.
3. What has changed after an update, or a confirmation that a step finished, here or elsewhere.
4. A quiet status notice, such as a saved session.
5. Setup for this device, then setup for other devices.
6. Cleanup.
7. An offer: the month that ended, or the stickers.
8. The offer to show your staff what you mean.

A Mac app that is too old for its home shows “Update Regular Staff” in place of a refresh, because it cannot open the newer screens. Update opens the bundled update page.

A problem or version interrupts at once. After the interruption, the same step can return. Defer the next step until the app opens again. A width change or a new screen keeps the same choice.

Keep the × visible on setup and cleanup steps and on offers, even on touch screens. An offer that runs has none. Dismissal permanently hides that request on the device. Keep the action in Settings. Give each device its own stable request ID. Versions have no ×. A problem has none either, except a stopped connection.

## What has changed

After an update, “What has changed” takes the place of the short “Updated”. Its line and its picture come with the release, and a press opens [the page of the release](what-has-changed.md) on the right. The card stays until somebody opens it or presses the ×. The home saves that beside the update, so the card then leaves each device and stays away after a restart. A release without a page shows “Updated” for eight seconds. The iPhone app always shows “Updated”.

## A stopped connection

A connected service that signed out shows a problem card. One account: “Gmail stopped”, and a press opens its sign-in. Two or more: “2 services stopped”, and a press opens Settings, Connections and lights the rows. The × hides the card on this device for those accounts. If one of them works again and stops later, the card shows again. `web/src/lib/connections/stopped.ts` holds the rule, and `SidebarCard.stopped` holds it on iPhone.

## The sticker offer

“Your staff, on real stickers” opens Order stickers in Settings. It shows in the wide layout when the oldest Manager is two weeks old and the home has at least two Managers beside The Boss. It stays for one day from the moment it is on screen. Ignored, it returns after two months. A press or the × hides it on this device for good. `web/src/lib/stickers/offer.ts` holds the rule. Its picture shows real characters as stickers in place of the felt room.

## Your month, wrapped

“Your December, wrapped” offers [the page of the month that ended](wrapped.md), and says which agent writes it and about how many tokens it uses. A press starts it, and the card then shows the two steps. When the page is ready, the card stays on that device until somebody opens it. If no agent can write, the card says what is missing. If it fails, the card gives the reason and “Try again”. The × hides the month on this device. The month then waits in Settings, Wrapped. `web/src/lib/wrapped/month.svelte.ts` holds the rule.

## Self-improving staff

This card offers [the memory](memory.md) and opens its page in Settings. It shows on the web and in the Mac app after the steps for this device and the iPhone, while nobody has set the memory up. The iPhone app does not show it.

## Show your staff what you mean

This offer starts [pointing at the window](conversations.md#attachments-in-composers). It is the last of all cards. It shows in the Mac app and in a browser that can take the picture, not at phone width. It leaves for good after the first picture that the User sends or attaches, or after the ×. `web/src/lib/capture/offer.ts` holds the rule.

## On a phone

Two setup steps show only at phone width in a browser or the installed app:

- “Keep it on your Home Screen” shows in the browser, from the second day on which that browser opens Regular Staff. On an iPhone it opens the steps. On Android it opens the browser's own install dialog, and does not show if the browser has none.
- “Know when staff need you” shows in the installed app while its notifications are off. A press asks for permission. It does not show if the phone blocks them, because only the phone's settings can change that.

## The felt room

Every card shows a felt scene, with its words on the empty wall. The images are in `assets/sidebar-cards/`, each named by its use, and every app reads the same files. The whole card activates its action. The × is a separate button.

| Use | Web height | iPhone sidebar height | Treatment |
| --- | ---: | ---: | --- |
| Problem | 196 px | 196 px | Night scene, light words, red action |
| Version or setup | 150 px | 164 px | Day scene, dark words, dark action |
| Small step or cleanup | 72 px | 80 px | Rail surface, 56 px tile on web or 62 px on iPhone |
| Quiet notice | 72 px | 80 px | Rail surface without a picture |

A scene carries its own light, so it looks the same in the dark and light themes. The large problems offline, a failed update and a machine that did not update use the Can’t reach scene. A stopped connection has a scene of its own, and so do two or more. An agent of the setup that did not install is a slim card without a picture. Refresh uses the Update scene. On hover, the picture grows to 105%.

The browser loads the two connection scenes at the start, because a lost server cannot send them. The Mac app carries every picture in its own bundle.

Use an action or fact for the title and a reason for the line. Aim for 24 and 36 characters respectively. Use Regular Staff as the product name. Omit exclamation marks.

While the action runs, replace the pill with a spinner and progress text. Add a track for a version. On success, show the result for eight seconds and fold the card away. The scene stays, with a small tick. A card can name a second scene for this: Can’t reach turns from night to day. Slim cards retain their surface and dim the tile. Honor reduced motion.

## Web requests

Publish a request in `sidebarRequests` from `web/src/lib/sidebarCards.ts`. Set its phase to `running` or `done` as the feature changes. Remove the request when it no longer applies. Report completion once, even if another device did the work. The update receipt supplies its own eight-second deadline.

See [four fictional requests](../web/tests/owner-updates.test.ts). Each request names its picture without the extension. A new use needs a new felt scene in the same room, with an empty wall on the left.

Keep Review, conversations, failed sends, toasts, tips, tours and other news out of this place. The page of a new release is the one piece of news that has a card. Do not put these cards above the message box.
