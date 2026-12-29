# What has changed

Each release brings one page that shows what is new. After an update, [a card in the sidebar](sidebar-cards.md#what-has-changed) opens it on the right. Later it is in Settings, Devices, under the home. A person who skipped a release sees only the page of the newest one. A fresh install shows no card.

## Where the next page goes

Put three files in `what-has-changed/` at the root of the repository, in place of the ones of the release before:

| File | What it is |
| --- | --- |
| `index.html` | The page. It holds its own styles, scripts, fonts and pictures, and loads nothing. |
| `picture.webp` | The picture of the card, 720 x 480 pixels. The words of the card stand on its left side in dark ink, so keep that side light and empty. |
| `card.json` | The name of the release and the line of the card, about 36 characters. |

```json
{ "release": "3 January 2027", "line": "Answer in the chat, and calmer reviews." }
```

There is no template. Each page has its own look, and the app draws only the card and the line over the page. Make it for a width of 360 pixels and up, and for light and dark with `prefers-color-scheme`. A link such as `/#/settings/connections` opens that page of the app.

The repository is public, so the page must hold no private names, pictures or texts.

A release that has nothing to show says so. Then remove the other two files and write the reason. The person sees the short “Updated”, and Settings shows no page.

```json
{ "release": "4 January 2027", "no_page": "It only repairs the installer." }
```

## What checks it

`server/environments/release/testing/check_release_page.py` runs on each pull request into `main`. It stops a release without these files, and one that still has the page or the name of the release before.

## How it reaches the person

The folder goes into each package with the rest of the repository. `server/environments/updates/release_page.ts` reads it and sends the page sealed, as other HTML pages: it has no login and cannot read the home. The update status says if the card waits. When somebody opens or closes the card, the home writes that into the record of the update, and each device follows.

The iPhone app does not show the page yet.
