# Sidebar cards on web and iPhone

Regular Staff shows one card above Review. At phone width, the browser shows it above the bottom bar. The iPhone app uses its sidebar. Connection and update covers take precedence over every card.

## Where Can’t reach appears

Show only one connection sign at a time.

- In the iPhone app, use the top banner from “iPhone offline screens say why” for Can’t reach. Never show a Can’t reach card in the sidebar. The drawer stays closed most of the time.
- On the Mac rail and in every web layout, including phone width, use the card for Can’t reach.

Update uses a card on all three platforms.

## Which card appears

Use the first applicable entry. Break ties in request order.

1. A problem, including a failed machine update.
2. A new version or a refresh.
3. Confirmation that a step finished, here or elsewhere.
4. A quiet status notice, such as a saved session.
5. Setup for this device, then setup for other devices.
6. Cleanup.

A problem or version interrupts at once. After the interruption, the same step can return. Defer the next step until the app opens again. A width change or a new screen keeps the same choice.

Keep the × visible on setup and cleanup steps, even on touch screens. Dismissal permanently hides that request on the device. Keep the action in Settings. Give each device its own stable request ID. Problems and versions have no ×.

## Poster

Use the images in `assets/poster/`. The whole card activates its action. The × is a separate button.

| Use | Web height | iPhone sidebar height | Treatment |
| --- | ---: | ---: | --- |
| Problem | 196 px | 196 px | Full picture, red action |
| Version or setup | 150 px | 164 px | Full picture, translucent action |
| Small step or cleanup | 72 px | 80 px | Rail surface, 56 px tile on web or 62 px on iPhone |
| Quiet notice | 72 px | 80 px | Rail surface without a picture |

Keep full pictures on the right. Fade the left edge into the background. Mix 22% of the picture color into #121212 in both themes. On hover, brighten the picture and scale it to 105%.

Use an action or fact for the title and a reason for the line. Aim for 24 and 36 characters respectively. Use Regular Staff as the product name. Omit exclamation marks.

While the action runs, replace the pill with a spinner and progress text. Add a track for a version. On success, show the result for eight seconds and fold the card away. Full pictures give way to a pink check on green. Slim cards retain their surface and dim the tile. Honor reduced motion.

## Web requests

Publish a request in `sidebarRequests` from `web/src/lib/sidebarCards.ts`. Set its phase to `running` or `done` as the feature changes. Remove the request when it no longer applies. Report completion once, even if another device did the work. The update receipt supplies its own eight-second deadline.

See [four fictional requests](../web/tests/owner-updates.test.ts). Each request names the picture without the extension. Use a new color pair from the theme tokens for new artwork.

Keep Review, conversations, failed sends, toasts, tips, news and tours out of this place. Do not put these cards above the message box.
