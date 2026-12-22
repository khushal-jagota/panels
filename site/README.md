# Landing page

`index.html` is the Regular Staff landing page. The page itself is one self-contained file: the font, pictures and brand marks are inside it, and it makes no outside requests. Open it in a browser, or serve this folder with any static server.

The page is a set of rooms in a felt office. Each section is one picture, with its words on the empty wall to the left. Four sections also show a real screen of the app: the steps of a task, a Review note, a Manager's page, and the iPhone app's Review summary. The colours come from those pictures, not from the app. The font stack is the app's `--font-ui` from `assets/tokens.css`.

The files beside the page are for link previews and icons. Chat apps and browsers read them as separate files, so they cannot live inside the page:

- `og.jpg`: the 1200 × 630 share picture for iMessage, Slack, X, WhatsApp and LinkedIn.
- `favicon.ico`, `favicon-32.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`: the helmet icon. `scripts/app-icons/make_app_icons.py` writes them with the app's own icons.
- `site.webmanifest`: the name and icons for a saved home screen link.

The iPhone app's connect link also lives here:

- `connect.html`, served at `/connect`: the page that the code from Add iPhone opens when the app is not installed. It sends the person to the TestFlight invite. The home's address follows `#` in the link, so the site never receives it.
- `.well-known/apple-app-site-association`: Apple's file that lets the Camera open `/connect` straight in the app. It names the app as `FB99BBDJBA.com.khushaljagota.panels`.
- `_headers`: Cloudflare Pages serves the Apple file as `application/json`. Pages reads this file and does not serve it.

The page links to them by relative paths. Only the preview tags (`canonical`, `og:url`, `og:image`) use the absolute address https://regularstaff.com, because chat apps need a full address.

"Get Regular Staff" opens the official installation guide. "Regular Staff for iPhone" opens the TestFlight invite.

## Publish on Cloudflare Pages

The site lives at https://regularstaff.com. It is the Cloudflare Pages project
`regularstaff` in Khushal's Cloudflare account, which also holds the
`regularstaff.com` domain. Nothing deploys by itself: each publish is a direct
upload from an approved revision of `staging`.

To publish, copy this folder without `README.md`, then upload it:

```sh
mkdir -p "$TMPDIR/deploy"
git archive origin/staging site | tar -x -C "$TMPDIR/deploy"
rm "$TMPDIR/deploy/site/README.md"
npx wrangler pages deploy "$TMPDIR/deploy/site" --project-name regularstaff --branch main
```

Wrangler needs a sign-in with the `pages:write` scope, for example
`wrangler login --device --scopes account:read user:read pages:write zone:read`.

The domain setup in Cloudflare:

- DNS: `regularstaff.com` and `www` are proxied CNAME records to `regularstaff.pages.dev`.
- The redirect rule "Redirect www to regularstaff.com" sends every www address to the same path on https://regularstaff.com (301).
- "Always Use HTTPS" is on.
- Cloudflare Pages serves `privacy.html` at `/privacy`, and redirects `/privacy.html` there.

After a publish, check the landing page, `/privacy` and a link preview over
HTTPS while signed out. Unknown paths return the landing page with 200, so also check
that `curl -sI https://regularstaff.com/.well-known/apple-app-site-association` shows
`content-type: application/json` and that the body is the JSON file, not the landing page.
Apple's own copy is at `https://app-site-association.cdn-apple.com/a/v1/regularstaff.com`.
It can take a day to update. Use https://regularstaff.com/privacy in TestFlight Test
Information. When the public beta opens, publish again so the landing page
carries the live invite.
