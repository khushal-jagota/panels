# Browser tests

Playwright tests for Chromium and Electron, for risks that need a real browser. Fixtures and helpers are in `support/`.

Each case in the Chromium or Electron config needs an entry in [the test inventory](../../scripts/test-inventory.json). Name the failure and the boundary that needs the browser. List parameterized cases by their discovered titles. The required pull request typecheck verifies the entries and compares the limits with its base.

Raising a limit needs separate approval. For an approved raise, a repository maintainer sets the Actions variable `PANELS_TEST_CEILING_APPROVED_HEAD` to the exact approved PR head SHA. Rerun typecheck and clear the variable after the merge. A new commit needs a new approval.

After the server and Playwright dependencies are installed, check discovery from the repository root with `node scripts/check-test-inventory.mjs`. Discovery does not launch a server or browser.

## Running

The `browser` job in `.github/workflows/typescript-backend.yml` runs on staging pull requests, staging pushes, the nightly schedule and manual runs. The job lists the Chromium tests in its log and run summary. For changes outside browser coverage the summary says `Selected browser checks: none`. On a pull request, the required web check waits for both web and browser tests. A matching result on a staging push links back to the tested pull request. Run them on hosted CI, not on the VPS. To run them on a development machine:

```sh
npm ci --prefix server
npm ci --prefix web
npm ci --prefix tests/e2e
(cd web && node node_modules/vite/bin/vite.js build)
cd tests/e2e
node_modules/.bin/playwright install chromium
node_modules/.bin/playwright test
```

Run `node_modules/.bin/tsc --noEmit -p .` in `tests/e2e` to typecheck the tests.
