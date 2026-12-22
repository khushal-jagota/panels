# Sidebar cards

Regular Staff shows one card at a time above Review in the web sidebar. At phone width it shows above the bottom bar. The desktop app uses the same web screens. The cards tell the owner about a connection problem, a new version or a setup step. Connection and update covers take precedence over every card.

## Add a card

Publish a request in `sidebarRequests` from `web/src/lib/sidebarCards.ts`, under a stable ID for each device. Set its phase to `running` or `done` as the feature changes. Remove the request when it no longer applies.

A dismissed step or cleanup card stays hidden on that device.

## Code

- `web/src/lib/sidebarCards.ts`: the card type and the order of cards.
- `web/src/components/ShellStatus.svelte`: the card itself.
- `assets/poster/`: the pictures. A request names a picture without its extension.
- `web/tests/owner-updates.test.ts`: example requests.
