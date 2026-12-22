# Environment runtime

This folder builds, installs, updates and backs up a home, and collects machine metrics and status. See [Environments](../../docs/environments.md) and [Deployment](../../docs/deployment.md). `updates/` holds update state and the installer, `release/` builds releases and `backup/` takes and restores snapshots. The `panels environment` commands start at `commands.ts`.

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
