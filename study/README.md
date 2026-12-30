# SwiftUI in a Linux browser

Run the commands from the checkout root. The [earlier cloud trial](cloud-trial.md) uses extracted views. The first framework build uses the historical bootstrap in `study/files`. The watcher and named command discover the app sources in `ios/project.yml` at the selected revision. They copy whole files. Only the generated compiler input changes. The executable starts at `browser/Sources/Regular/Preview.swift`. The app in `ios` does not depend on this study.

## Prerequisites

Use the following versions to reproduce this run. Keep dependencies outside version control.

1. Use a private temporary directory in TMPDIR. Make a cache at `$HOME/.cache/phone-m01w7up0`. Use the verified Swift 6.4.3 release for Ubuntu 24.04 in its toolchain directory. Extract the corresponding WebAssembly SDK in its sdks directory. The SDK archive SHA-256 is `5f24408dc9737ce4cb23b7e3ed4306cabfa02cc02f22ab260b14579b955d4b12`. The host needs libncurses.so.6. For a private install, extract the distribution package to the cache under lib and provide the library to the toolchain linker too.
2. Check out [SwiftUIWeb](https://github.com/Vitorsilveira31/SwiftUIWeb/tree/bd9bd8287b2597637bb01768f12466cdc3634d6c) at that revision in `.study-tools/swiftuiweb`. Keep the upstream checkout intact. Install @oven/bun-linux-x64 1.5.0, shaka-player 5.3.5 and playwright-core 1.65.1 with npm under `.study-tools`, with install scripts disabled. Make bun available in the cache bin directory. The capture scripts use Playwright Chromium headless shell 1260. Adjust its executable path on a different host. Python 3 and Pillow run the comparisons. Install PyYAML 6 (MIT) for the XcodeGen project reader.
3. Create the cache bin directory. Run each build or test in sequence. The wrapper runs one limited user service for each command. Stop a watcher before running another build.

```sh
bash study/limited.sh bash study/lower-host.sh
bash study/limited.sh bash study/build.sh
bash study/limited.sh node study/avatars.cjs
bash study/limited.sh node study/felt.cjs
bash study/limited.sh python3 study/watch.py --once
```

The first build runs SwiftUIWeb's lowerer and SwiftPM. The watcher reruns lowering, then reuses SwiftPM's object files and its WebAssembly link command. It replaces the executable atomically. It checks all included Swift bodies against the same snapshot. A failed gate leaves a visible diagnostic. A save during a check waits for that check. The watcher tracks the selected application files and Regular support sources. Repeat the full build after a framework or manifest change.

## Local use

The server serves an allowlist of browser assets from the checkout and its sibling build-cache. It listens only on loopback port 48474. Keep it private. Do not serve the checkout or the build directory.

```sh
systemd-run --user --unit=iphone-preview --collect -p MemoryMax=6G --working-directory="$PWD" nice -n 15 /usr/bin/python3 study/serve.py
bash study/limited.sh python3 study/watch.py
```

Open the preview.html path on the assigned private host. Changes to the app data stay in the local fixture. No account or real service is required. The browser uses its own text selection and editing. The collection view uses the app's data source callbacks and layout plus a browser scroll area. Check the preview notes before judging native behavior. Stop only the service you started.

## Checks

With the server running and the watcher stopped, use the same wrapper for each command. Run `node study/flows.cjs` for the main routes, `node study/touch.cjs` for touch scrolling, and `node study/stage.cjs` for formatted editing. Run `node study/bench.cjs ../artifacts/times-new.json` in a private session. It changes disposable source copies ten times and restores the baseline. Give it a new file name for each run. The screenshot comparisons require the separate private Simulator captures and JSON. Do not publish those files. Supply fixtures and captures at the same size, date, locale and text scale.

## Open components

SwiftUIWeb uses MPL 2.0. Its source, license and third-party notices are linked in the preview. It includes Lucide and Feather icons under ISC and MIT, and Tailwind under MIT. This study uses the open Swift compiler, Swift standard library and SwiftSyntax under Apache 2.0 with the Swift runtime exception where applicable. Shaka Player and Playwright use Apache 2.0. Bun uses MIT and its bundled components retain their own licenses. Pillow uses the MIT-CMU license. The preview uses system fonts and original paths for additional icons. The Felt artwork and renderer belong to the app. No proprietary preview files, Apple fonts or symbol files are in the study.

## One command for a named page

After the initial build, start the private server as above. Write the assigned private HTTPS origin, with its port and without a trailing slash, to `../build-cache/browser/private-host`. Use a trusted local branch or a fetched ref in this project. The command does not check it out. Stop the watcher while the command uses the shared compiler lock.

```sh
study/preview origin/staging Settings
study/preview my-branch "Task types" --base origin/staging
study/preview --help
```

The command stages every Swift source in the Panels application target in the chosen revision. It ignores resource phases and test targets. It checks imports, conflicts with fixture declarations, and compiler diagnostics. The report lists omitted paths and reasons. New and moved inputs have new cache keys. The driver compiles the remaining files and checks them together. It uses the study in this checkout and the existing framework build. It prints a private page link and a PNG link. The default comparison uses the common ancestor with origin/staging. For an ancestor of staging, it uses the first parent. For a different comparison, supply the exact base. The report lists each changed file outside the build. A compiled file can contain a branch that the named page does not exercise. Check the picture.

If Swift rejects the remaining module or the page fails to open, the command exits unsuccessfully and gives a diagnostic link. It never labels a previous picture as the new build. Links depend on the private preview service, its current browser assets and the local build cache. Keep the study and its dependencies fixed for a comparison. Only invented data is available. The optional fixtures change sample data only.

Run `python3 study/merged.py` from a clean study tree to capture the fixed five pairs once. It calls the limited wrapper for each build. It refuses to overwrite an existing comparison.

## Build failures and change coverage

The named command retries known failed screens in a smaller target. It omits the entire offending file, plus callers that cannot build without it. It reports omitted paths, affected pages and compiler errors. An unavailable boundary only draws an explicit warning. A shared type error outside the supported boundaries can still block the build. The watcher stays strict and checks the whole selection. Neither mode substitutes a previous revision. The picture flags omitted app changes. Share the page for the full list and reasons.

For a compiler-only census, run the following command with a local revision, an ISO date and a new output directory. It takes the first 40 qualifying first-parent changes under ios/Panels with the current theme name. It always runs both Swift stages on a successful build, without the isolation retry or a browser.

```sh
bash study/limited.sh python3 -B study/audit.py origin/staging "$since" ../artifacts/survey
bash study/limited.sh python3 -B study/survey-page.py ../artifacts/survey
```

The pan bridge supports one pointer and local coordinates. The fixture cache supplies two offline graphics. The app reads their declared sizes. The unchanged ChatPageView uses a browser frame with a sample form. It can resize and request a local draft. It cannot deliver replies, load remote content, or verify native scroll position. Check full screen behavior on Apple. The frame has an opaque origin, a fixed script hash and a private message port. Only two local choices and bounded heights cross the port.

For revisions before the internal Swift rename, only the study support symbols use the earlier spellings. The reviewed app files remain byte-for-byte copies. The named fixtures also include a catalog with one Worker-only program, a working Worker, and local page links. Use `--fixture livecard` with Chat or `--fixture answer` with Review to exercise the sample form.

To repeat a second fixed comparison, pass the saved JSON plan to study/merged.py. The plan names the frozen study tree and five different changes. Both runs refuse to overwrite existing evidence.


## Warnings and checks

Use a top-level named Swift View or a capitalized view factory for a substitute. Return Unsupported at the missing part or draw a visible warning for a partial implementation. The build rejects unmarked declarations by convention in the support directory. This check is lexical. It cannot detect all missing behavior inside a control or an unvisited branch. Generic controls, data, services and view modifiers need separate tests. A link can belong to a different message, so a link-only flag is a request to check, not proof of failure.

Run these in sequence. Supply a successful named build ID for each browser check.

```sh
bash study/limited.sh python3 -B study/tests/project.py
bash study/limited.sh python3 -B study/tests/markers.py
bash study/limited.sh node study/tests/gaps.cjs "$settings"
bash study/limited.sh node study/tests/closed.cjs "$review" reviewForm
bash study/limited.sh node study/tests/closed.cjs "$chat" chatForm
```

With a saved selection from the Reviewer, pass a JSON plan with round 3 to study/merged.py. Do not edit the study between revisions.

## Code and offline pages

The app registers the Code request in TicketAPI. The preview supplies local repository records in the wire format. TicketCodeModels decodes them and TicketCodeRow draws them. Use the Worker page to open the result. The sample contains a repository with an unpushed file. The failures fixture also gives the first stage a failed command and Schedules a settled Manager.

The app supplies SealedHTMLView, SealedPage, its light appearance and the branch's style resources. SwiftUIWeb lowers those sources for the browser. The browser replaces the native web host and scroll position callbacks. An offline frame takes the two style blocks and the escaped fragment from the closed page. The frame creates only supported elements and attributes. A fixed local script uses a private port for height changes and the two sample answers. A warning marks the local form. It cannot test the app's networking, permissions, scripts, web view lifecycle or full screen reply. A branch supplies no script to this frame.

Run the additional checks on a Worker build and the private preview.

```sh
bash study/limited.sh node study/tests/worker.cjs "$worker" worker
bash study/limited.sh python3 -B study/tests/page_resources.py
bash study/limited.sh node study/tests/unsupported-card.cjs "$chat"
bash study/limited.sh node study/tests/phone.cjs
```

### Additional browser dependencies

Before the first build, put these source checkouts in the private tools directory. No dependency source goes into this branch.

```sh
git clone https://github.com/amosnier/sha-2.git .study-tools/sha-2
git -C .study-tools/sha-2 checkout --detach 565f65009bdd98267361b17d50cddd7c9beb3e6c
git clone --branch v1.3.2 --depth 1 https://github.com/madler/zlib.git .study-tools/zlib
```

The C target uses [sha-2](https://github.com/amosnier/sha-2/blob/565f65009bdd98267361b17d50cddd7c9beb3e6c/LICENSE.md) under 0BSD for attachment identifiers. Jean-loup Gailly and Mark Adler’s [zlib](https://github.com/madler/zlib/blob/da607da739fa6047df13e66a2af6b8bec7c2a498/LICENSE) uses the zlib license for raw deflate. Both sources stay unchanged with their notices. The optional SwiftUIWebCrypto target is absent in this browser profile. The demo has no system keychain. Requests fail with the unavailable status. The browser has no native movie exporter. The app receives the export failure.

## What the larger target checks

The preview reads the selected revision's target and verifies the Swift inputs before lowering. Count a file once. Code inside an inactive platform condition does not run. A selected file does not establish that a given line ran. Use a matching sample state and check the visible change.

The offline transport supplies invented home responses, including navigation records, conversation snapshots, page readings and portraits. The app decodes the messages and chooses its own controls. SwiftData records last only for this run. The app's launch delegate, server writes, remote accounts, phone notifications, device media and system sharing cannot be tested here. A browser clipboard write requires an explicit tap. The sidebar, app shell and device erase are outside the current target.

Run the discovery regression and the phone checks in sequence. The first check simulates a change within a dependency that lets a previously excluded caller compile. The second needs the loopback preview.

```sh
bash study/limited.sh python3 -B study/tests/discovery.py
bash study/limited.sh node study/tests/phone.cjs
```

## Rendering checks

Select a text size in the browser while a destination is open. The preview sends the change to Swift through a DOM component. The trait-aware UIKit font call follows this size. Some fixed fonts and body styles have identical CSS in SwiftUIWeb. For nonstandard sizes the browser estimates common body styles and puts a warning in the picture. Verify line breaks, fixed text, accessibility sizes and controls on Apple devices.

A collection uses the navigation bar inset for its scroll range. Swift places its gradient relative to this inset. Prepared text uses browser line boxes when the text reader mounts. A content-height sheet includes space for its toolbar and the home indicator. The host checks for unsupported sheet sizes and a first row that starts above the safe inset. A style-only update can replace a shape without mounting a new view. Paint and corners follow the current Swift data even after this update.

Run the following checks on a named Manager run and a named Chat run with the default data. Supply the run IDs printed in the private links.

```sh
bash study/limited.sh node study/tests/behavior.cjs MANAGER_RUN_ID
bash study/limited.sh node study/tests/paint.cjs CHAT_RUN_ID
bash study/limited.sh python3 -B study/tests/compare.py MANIFEST.json RESULTS.json
```

The picture check uses Pillow. Its JSON manifest is an array of objects. Each has a unique name and paths called apple, browser and optionally previous. Paths are relative to the manifest. Use the same state and size. The check compares images at 402 by 874 points. It reports mean channel error and the percentage of pixels where any channel differs by more than 24 of 255. It flags a blank image or an increase of more than one percentage point, one mean channel level or twelve levels in a 64-point square. An alert requests inspection. A small score cannot certify the text, a control or its behavior. Check element frames separately.
