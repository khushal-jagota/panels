# Deployment

A release is built and checked once as sealed packages for Linux and Apple Silicon, and those same bytes are installed. A push to `main` publishes. Installation happens only when the owner presses **Update**. The host never builds code.

## Publication

A release pull request into `main` builds and checks the packages. The release Ticket [selects extra checks](../scripts/release-prep/README.md#choose-checks-for-the-release-pull-request) from the risks since the last release, and the pull request states that choice even when none apply. A change to installs, updates, packages or stored data selects the installed upgrade on each affected platform. A failed or skipped selection blocks publication.

```text
staging PR or push → server and web suites
PR into main → native builds and startup checks + selected checks
merged main → match the checked record → sign and check Mac package → publish
```

The publisher also checks the committed [iOS review](ios-compatibility.md). GitHub Releases keeps the archives, manifest and evidence permanently. The desktop release stays GitHub's latest release. Machine compatibility checks use [retained baseline archives](../ops/machine-release-baselines.md).

## What a release is

The archives and a manifest hold the server, the built screens, the Node runtime, the agent SDK packages and the machine code for each system. Installation runs no package installer and no source build.

The host supplies the system libraries in the release's runtime contract, media tools such as `ffprobe`, and credentials. Credentials, data and logs stay outside the release, so replacing the app does not replace them. Conversations use owner-maintained agent CLIs that an app update does not change ([Conversations](conversations.md)).

## How an install happens

The server finds a new release on GitHub, downloads, checks and unpacks it beside the live app, and only then offers **Update**. The press stops new sends, stops the home, and hands over to an independent installer, a separate systemd unit on Linux or a LaunchAgent on a Mac. It runs from the previous release. It starts the new release, waits for it to be healthy and for the home's own machine to connect, and then reopens writes.

The update restarts the server, so it interrupts the agents that the server runs itself. Restart recovery resumes them. Ticket agents run through machine code and keep their processes. Each machine then updates on its own, with its own state and retry ([Executor](executor.md#updates-and-health)). The [Mac app](desktop.md#app-updates) has a separate build workflow and can update from the same button.

A first install on a Mac home follows the [Mac procedure](../ops/mac-home/installation.md).

### Check for old agent processes

Before the first start of the release that moves the server's Tickets to machine code, run:

```
panels legacy-agents dry-run --database-path <PATH>
```

It reports old agent processes without signaling them, and it does not write the database. If the database changes during the copy, the command refuses, so run it again. An unproven record gives a nonzero exit status and needs review before the change-over.

## What can be undone

- **Before the stop.** A refusal or a failed snapshot leaves the running app unchanged.
- **During the trial.** A failed release is rolled back to the previous one. An update that changes the database takes a [snapshot](backups.md) first and restores it. Its checks cover the changed tables, so damage elsewhere can go unseen until the next full backup.
- **After success.** The database is never restored automatically. A previous app refuses a database at a different revision. To go back after a schema step, restore that update's backup while the service is stopped. **Data written after the step is lost.**

If rollback fails, writes stay closed. Diagnose it from the installer journal, and keep both releases and the snapshot.

The archive digest detects damage after a write. If something wrote into the installed tree, leave it in place and report it. Never clean the installed tree to force an install through.

## The private route

Publication never changes Tailscale Serve. If the private route is lost, run the manual workflow `.github/workflows/recover-private-route.yml`.

## Code

- `.github/workflows/publish-typescript-release.yml`: publication. `desktop.yml`: the desktop app, with its Apple secrets in [signing](../ops/desktop/signing.md).
- `server/environments/release/`: building, sealing and admission.
- `server/environments/updates/`: discovery, the press, the attempt record and the card ([update API](../server/environments/updates/README.md)). Its `installer/`, `machine/` and `darwin/` folders hold the installer, external machine updates and Mac home updates.
- `web/src/lib/updates/`, `ios/Panels/Features/More/Updates/`, `desktop/server_update_page/`: the clients.
- `ops/panels-environments/`: user units.
- `scripts/dev`: the npm launcher for development. Development state stays separate from the installed app.
