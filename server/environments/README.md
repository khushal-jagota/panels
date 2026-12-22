# Environment runtime

This folder builds, installs, updates and backs up a home, and collects machine metrics and status. See [Environments](../../docs/environments.md) and [Deployment](../../docs/deployment.md). `updates/` holds update state and the installer, `release/` builds releases and `backup/` takes and restores snapshots. A release download has a time limit of 60 seconds for each network read, not for the whole download. The `panels environment` commands start at `commands.ts`.

## Add a schema step

1. Create `../core/database/schema_steps/ts_<yyyymmdd>_<change>.ts` with a `revision` and `apply`.
2. Append it to the end of `SCHEMA_STEPS` in `schema_steps/contracts.ts`. After a merge, keep the line from every branch.
3. Register it in `updates/installer/testing/upgrade_assertions.ts`.
4. Run these from the repository root:

```sh
node server/core/database/tools/generate_seed.ts
node server/core/database/tools/generate_seed.ts --check
```

Do not rename existing steps, because live databases store their names.

**Data loss:** the update snapshot does not copy served files. A step that changes file contents needs its own backup.

## An update that stops in the middle

`updates/logic/recovery.ts` decides what follows an update that stopped in the middle. The update record, the marker file and the selected release go in, and the next action comes out.
The installer, the app at its start (`updates/interrupted_install.ts`), the running service and the trial check all ask it. The installer and the start share one return (`updates/recovery.ts`), which puts back the data before the app. The running service owns the open database, so it asks its supervisor for a restart instead. If the facts do not agree, writes stay closed and the app does not start on data that can belong to another release.
The oldest supported home release is server `a75fe0366af5` from 1 December 2026. If an update from an older home stops in the middle, the new app refuses to start and leaves the data and the backup for a manual repair.
