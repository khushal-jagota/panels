# Website

`index.html` is the Regular Staff landing page. The font is inside it. The brand and agent marks are files in `pictures/`. Each scene has a numbered caption for screen readers. Edit the third caption in `web/site/section.html` and the others in `index.html`. The rooms, the app faces and the examples of ready Managers use files in `characters/` and `pictures/` on this website. The browser loads the first picture early and each other room when the visitor comes near it. The pictures of ready Managers load when the section comes within one screen of the visitor. Use a static server to see them.

Each illustrated room places a transparent picture over HTML and CSS. The picture and the app share a coordinate system. The stage uses a focus box on narrow or upright screens. The first screen, the agents, the staff screen, the steps, the question and the Manager also have an `-upright` picture for phones. After the first picture paints, the top computer loads an isolated light workspace from `web/site/workspace/`. The original drawing stays visible until the styled workspace has layout and has had a frame to paint. A failed load keeps the drawing. The app supplies the sidebar, navigation, groups, stages, review motion and approval picker. Local records and messages reset on reload. The frame fits a 920 px desktop with a 268 px sidebar into either picture. At widths through 700 px, the corner button enlarges the same frame and switches to compact navigation. Compare both layouts after changing the app. Check the two hover previews, both approval steps, Send back, Skip and reopening the phone view. The other screens remain illustrations. The phone in the park shows Review of the iPhone app, at a width of 390 points. Each section with a picture, except the last, is at least as tall as the window. On a phone the words stand on felt: `pictures/felt-wall.webp` is a grey tile that the page blends with `--wall`. A phone picture can be much taller than the window. `data-edge` is the edge of the main object in a picture, and the script moves the picture so that the words do not stand on that object. A section has a `wide` and an `upright` stage, and CSS shows one of them. Each section sets `--wall` to the colour of the wall in its picture. The walls go from morning light to late sun, then to night. Keep the canvas inert and give the stage a text description. The first style block is shared with the Managers to hire page. Keep landing page scenes in the second block.

The section "Also in the office." is a bento: four tiles of felt, with one feature in each. It has no picture room and is as tall as its content. Its style, words and script stand together between the `bento` comments in `index.html`. From 701 to 1100 px the grid has two columns. At 700 px and less, the tiles are one row that scrolls sideways. A press on a service sets or removes its tick, only in the page. `pictures/services.webp` holds the ten service icons in one row, in the order of the buttons. The four felt puppets are `pictures/bento-*.webp`. An image model made them from the avatars of the app, for the Tickets "3D felt characters for bento" (`t_jag470mc`) and "Put felt puppets in the bento" (`t_wz7k0zwq`). No script in the repository makes them again. The eyes of three puppets are holes in the wool: the whites lie behind it, the pupils are HTML between the two, and a small script moves them with the mouse. The title and the four tiles must fit in one window of 1440 × 900. The tiles hold invented content only.

The section "One person. A whole office." shows a chart of the tasks that one person finished with their Regular Staff in one month: 2,025, in the 30 days from 25 November to 24 December 2026 (UTC). Its style, words, chart and script stand together between the `proof section` comments in `index.html`, and `pictures/proof.webp` is its room. The line is the running total at the end of each day, and the card shows the tasks finished on one day. The numbers are fixed. If they change, change the line, `DAY` and `AT` in the script, the total, the dates and the description for screen readers together.

The buttons are felt. The six `pictures/key-*.webp` files are three colours of wool (dark, cream and green) and their seams. A button keeps the two ends of the wool and stretches only the middle, and the seam repeats whole stitches, so one picture fits each width. The rules for `.felt-key` are in `index.html`, and those for Ask AI are in `web/site/ask.css`.

`packages.html`, served at `/packages`, is the Managers to hire page. It is the only page with an outside request: it asks `https://packages.regularstaff.com/packages` for the list, and for one ready Manager when a person opens it. [The list](../package_list/README.md) is a separate service. If it does not answer, the page still shows our own examples.

`review.html`, served at `/review`, gives away the performance review: a person pastes one text into Claude Code or Codex, and gets a story about their year with their agents. The build writes the page from `web/site/review.html`, `review.css` and `review.ts`. The jester holds the story in a hole of `pictures/asks.webp`, or of `pictures/review-upright.webp` on a phone. That second picture is `asks-upright.webp` with a taller sign. `review.tgz` is the package that the pasted text downloads. `performance-review/` holds the parts of the page that come from the package: the player, the invented story in `story.json`, the letters, and a copy of the scripts to read. The page needs no other address and has no counter. Change `review.tgz`, the scripts and `player.js` in `performance-review/` together, because they are from one build of the package. The package makes no page while a shared picture or video would show the name of a project. A test in `web/tests/website-packages.test.ts` runs the package and compares it with the scripts.

`docs/`, served at `/docs/`, holds the docs. The build writes this whole folder, so do not edit it by hand. [How to write the docs](../web/site/docs.md) says how to add a page, link pages, hold a page and check a claim. The colours follow the light or dark setting of the reader's device, until the reader chooses Light or Dark with the button beside the name. The browser keeps that choice. The gutters have the colours of the frame of the app, at its default strength, Calm.

The **Ask AI** button floats on the docs and on the landing page. It opens Claude or ChatGPT with a first message, or copies the message. The message names `https://regularstaff.com/docs/`, and asks the AI to open the pages that it needs. It uses no key and no server of ours. On a small screen, the button in the docs goes away while you read down.

`0a8176e03443fcdbb08457c9d6a7d701.txt` proves to IndexNow (Bing and others) that a message about new pages comes from us. The value is public. Keep the file at the root of the website.

## The parts that come from the app

`web/site/` builds the sample workspace, the Managers to hire section of `index.html`, all of `packages.html`, all of `docs/`, `characters/`, `sitemap.xml` and `pictures/grain.png`. The characters, scenes and colours are the code of the app. It also writes the light colours of the app into `index.html`. Where the page draws the app, write `var(--app-<name>)` for the token `--<name>` in `assets/tokens.css`, never a colour value, and put no filter or gradient over the screen, because that changes its whites. The chart keeps its own blue and the ink of its dates. After a change there, or in `web/site/`, run this and commit the result:

```sh
npm --prefix web ci
node web/site/build.mjs
```

The workspace files are build output. Leave them out of commits. Build before serving a local copy. The web check runs `--check` to compile the sample and compare the tracked pages and assets. The browser check opens a fresh upload in Chromium and waits for the embedded Review page to appear. The build also writes the content security policy in `_headers`. It permits only our own scripts, by a hash for each inline one and as files of this website, and requests only to this website and the list. Edit the rest of `index.html` by hand, then run the build too, because the Managers to hire page takes its style, header mark and footer from there.

- `examples.ts` holds the names, lines and workers of our eight ready Managers, for both pages. `example_guides.ts` holds what stands inside them. An official ready Manager in the live list replaces the example with the same `id` on the Managers to hire page. The landing page always shows the examples.
- `section.html` turns the lockers on: change `data-show="screen"` to `data-show="lockers"`. A visitor downloads the pictures of only the one that is on.

## Other files

The files beside the pages are for link previews and icons. Chat apps and browsers read them as separate files, so they cannot live inside the page:

- `link-front.jpg`, `link-packages.jpg` and `link-review.jpg`: the 1200 × 630 pictures of a shared link. All words stand in the middle 630 × 630, because some apps cut a square from the middle, and none stand at the lower left, where X can write its label. Keep each below 300 KB. Apps keep a picture by its address, so a changed picture gets a new file name.
- `og.jpg` and `performance-review/og.jpg`: the older pictures. Posts that people already shared still use them.
- `favicon.ico`, `favicon-32.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`: the helmet icon. `scripts/app-icons/make_app_icons.py` writes them with the app's own icons.
- `site.webmanifest`: the name and icons for a saved home screen link.
- `robots.txt`: blocks nobody and names `sitemap.xml`. Cloudflare adds its own text to it.

The iPhone app's connect link also lives here:

- `connect.html`, served at `/connect`: the page that the code from Add iPhone opens when the app is not installed. It sends the person to the TestFlight invite. The home's address follows `#` in the link, so the site never receives it.
- `.well-known/apple-app-site-association`: Apple's file that lets the Camera open `/connect` straight in the app. It names the app as `FB99BBDJBA.com.khushaljagota.panels`.
- `_headers`: Cloudflare Pages serves the Apple file as `application/json`. It also sends the content security policy. Pages reads this file and does not serve it.
- `_redirects`: sends the old address of a renamed page of the docs to the new one. The build writes it from `MOVED` in `web/site/docs/list.mjs`. Pages reads this file and does not serve it.

The page links to them by relative paths. Only the preview tags (`canonical`, `og:url`, `og:image`) use the absolute address https://regularstaff.com, because chat apps need a full address.

"Download for macOS" downloads the newest released Mac app, which needs Apple Silicon and macOS 15 or newer. On a phone, the top bar of the Managers to hire page says "Mac app". The line under the main button and under the button of a ready Manager links to the official installation guide for Linux. "Regular Staff for iPhone" opens the TestFlight invite.

## Publish on Cloudflare Pages

The site lives at https://regularstaff.com. It is the Cloudflare Pages project
`regularstaff` in Khushal's Cloudflare account, which also holds the
`regularstaff.com` domain. Nothing deploys by itself: each publish is a direct
upload from an approved revision of `staging`.

From a clean checkout of the approved revision, build a fresh upload. Use a new folder so no old files remain. The build includes the current workspace and leaves out held docs.

```sh
npm --prefix web ci
upload=$(mktemp -d "$TMPDIR/site.XXXXXXXX")
node web/site/build.mjs --publish "$upload"
npx wrangler pages deploy "$upload" --project-name regularstaff --branch main
```

Upload `_headers` only together with the pages of the same build. It allows the inline scripts of exactly those pages.
With the `_headers` of another build, the browser blocks the scripts of the landing page or the Managers to hire page. If an
upload mixes files of two builds, make the script hashes in `_headers` again from the pages in that upload.

Wrangler needs a sign-in with the `pages:write` scope, for example
`wrangler login --device --scopes account:read user:read pages:write zone:read`.

The domain setup in Cloudflare:

- DNS: `regularstaff.com` and `www` are proxied CNAME records to `regularstaff.pages.dev`.
- The redirect rule "Redirect www to regularstaff.com" sends every www address to the same path on https://regularstaff.com (301).
- "Always Use HTTPS" is on.
- Cloudflare Pages serves `privacy.html` at `/privacy`, and redirects `/privacy.html` there.

After a publish, open the docs, press Claude and ChatGPT in the Ask AI menu once each, and see that the answer comes from the docs. Check the landing page, `/packages`, `/docs/`, `/privacy` and a link preview over
HTTPS while signed out. An unknown path shows `404.html` with status 404. Also check
that `curl -sI https://regularstaff.com/.well-known/apple-app-site-association` shows
`content-type: application/json` and that the body is the JSON file, and that `curl -sI https://regularstaff.com/` shows `content-security-policy`.
Apple's own copy is at `https://app-site-association.cdn-apple.com/a/v1/regularstaff.com`.
It can take a day to update. Use https://regularstaff.com/privacy in TestFlight Test
Information. When the public beta opens, publish again so the landing page
carries the live invite.
