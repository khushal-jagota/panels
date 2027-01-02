# Things on the screen

The one way to open a thing, such as an event, a page or a list, and to come back from it. Each part hands in the view of its kind. What is the same for each kind stands here once.

## Main concepts

- **Address:** each thing has one, and so has a part of it, such as one day of a repeating event. `server/shared/thing_address.ts` holds the list of kinds and the forms of their addresses. An old form keeps working.
- **Open in place:** a thing takes the place of the page that led to it. The history of the window is the one list of pages.
- **Back:** it names the page before this one and goes to the same point of it. Escape and the Back of the browser lead to the same page. In a new tab there is no Back.
- **The place on the right and the place below:** the history and the message box. Another part hands them in, and this module knows neither.
- **Change not sent yet, and your last changes:** `contracts.ts` holds their form (`Send`, `Unsent`, `ThrowAwayUnsent`, `Did`). Their code is not built yet.

## How it works

`thingParts.ts` hands in the screens, the query that describes a thing and the two places, once and before the first page. Each kind of the list needs an entry, or the type check fails. A kind that does not open gives its reason in `no`.

`App.svelte` shows `ThingPage` for the address of a kind that has a screen. The code of the view loads beside the question to the home. The view and the message box stand there only after the first answer, so nobody types into a thing that is gone or in the Bin. The home answers that the thing is there, in the Bin or gone. In the Bin, the view is read only and a line above it offers "Put back". A thing that is gone has one line in place of the view.

Another part of the same thing keeps the page and its view, so half-typed words stay. The same is true when a person looks at an older state, and the view is read only until they leave it.

An address that no kind of this window knows can come from a newer home. The window then asks for the new release.

## Interfaces

Import from `web/src/lib/things/index.ts` only. `npm run check` refuses each other file of the folder.

- `open(thing, part)` opens it in place. A link uses `address_of(thing, part)`.
- `openEntries(thing, part, failed)` gives "Open in new tab" and "Copy link" for a right click.
- `ThingScreen` is the entry of a kind, and `ThingViewProps` is what its view gets: `id`, `part`, `readOnly` and `version`.
- `ThingControls` stands in a view. It puts buttons and menu entries into the top line, and can say that the view needs no message box.

A Ticket has an address and a name here, and opens on its own page in the workspace.

## Code

- `web/src/lib/things/`: the module. Start with `contracts.ts`.
- `web/src/thingParts.ts`: where each part hands in its kind.
- `web/src/lib/shellDestination.ts`: which address opens which page.

## Related documents

- [Things and their changes](things.md): the record of changes in the home.
- [Design](design.md): the page kit that the opened thing uses.
