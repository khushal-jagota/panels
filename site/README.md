# Landing page

`index.html` is the Regular Staff landing page. The page itself is one self-contained file: the font, pictures and brand marks are inside it, and it makes no outside requests. Open it in a browser, or serve this folder with any static server.

The page is a set of rooms in a felt office. Each section is one picture, with its words on the empty wall to the left. Four sections also show a real screen of the app: the steps of a task, a Review note, a Manager's page, and the iPhone app's Review summary. The colours come from those pictures, not from the app. The font stack is the app's `--font-ui` from `assets/tokens.css`.

The files beside the page are for link previews and icons. Chat apps and browsers read them as separate files, so they cannot live inside the page:

- `og.jpg`: the 1200 × 630 share picture for iMessage, Slack, X, WhatsApp and LinkedIn.
- `favicon.ico`, `favicon-32.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`: the helmet icon. `scripts/app-icons/make_app_icons.py` writes them with the app's own icons.
- `site.webmanifest`: the name and icons for a saved home screen link.

The page links to them by relative paths. Only the preview tags (`canonical`, `og:url`, `og:image`) use the absolute address https://regularstaff.com, because chat apps need a full address.

"Get Regular Staff" opens the official installation guide. "Regular Staff for iPhone" opens the TestFlight invite.

## Publish on GitHub Pages

Publish the approved `site/` folder on the `gh-pages` branch with
`git subtree push --prefix site origin gh-pages`. Set the GitHub Pages source to
the root of that branch, and set the custom domain to `regularstaff.com`. Check
the landing page, `privacy.html` and a link preview over HTTPS while signed out.
Use the privacy page address in TestFlight Test Information.

Publish from the approved revision that contains the matching links. When the
public beta opens, publish again so the landing page carries the live invite.
