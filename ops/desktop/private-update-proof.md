# Signed desktop update proof

Dispatch **Desktop app** (`.github/workflows/desktop.yml`) for the Ticket branch with `private_feed_url` set to `http://127.0.0.1:18769/`, its default. The workflow creates signed, notarized builds A, B, and C, and publishes no release. It then runs [the update proof](../../tests/e2e/desktop/signed_update_proof.ts) for each case on a disposable hosted Mac.

Two cases start with an earlier app and a real test home, the public home of 1 January 2027. `between` updates 0.0.11466 to build A with its own updater. `by-hand` puts build A in the place of 0.0.11442, as a person does with the DMG. Both leave unsent words, an unsent picture, a half-filled form, a setting and a window place in the earlier app, and find them in A. They also check that one app is left and that macOS shows no Keychain question.

If GitHub refuses to dispatch the workflow from the branch, give the Chief the commit and request a hosted signing and proof run. Use a private feed and an isolated Mac.

## Installer proof on Mac 1

Do not open Finder or show a dialog. Mount the DMG with `hdiutil attach -readonly -nobrowse`, check its contents and signatures, and copy the app with `ditto`. Preserve the existing installed app. Use a separate test location for the copy. Detach the image after the check.

If a real app launch is needed, launch in the background with `orderBack` and no dialog. `orderBack` and in-app hooks hide only the app's own windows, not dialogs from macOS.

Never launch a changed copy of the signed app. macOS checks the bundle before any app code runs, and a copy with changed files makes macOS show a "damaged" dialog. Before you launch a signed `Regular Staff.app` or any release bundle, run `spctl --assess --type execute -vv` on that exact bundle. If the check fails, do not launch it.

To test released code, unpack the release's app files and run stock Electron at the release's Electron version against them. Do not copy or change `Regular Staff.app` for this test. `spctl` rejects stock npm Electron as an ad hoc build, and that is expected. Instead, check three things before the launch: Electron has no `com.apple.quarantine` attribute, it is an unchanged npm install at the release's version, and it runs a plain app folder.
