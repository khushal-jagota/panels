# Regular Staff backup and restore runbook

For a full backup on demand, set `ROOT` to the installation directory that contains `app` and `data`. Run this command outside an update.

```sh
"$ROOT/app/bin/panels" environment backup-current --current-app "$ROOT/app"
```

The command reads `data/planner.db` online and prints the verified snapshot path under `data/backups`. Use the printed path for the isolated restore proof below. A custom installation can supply both paths explicitly.

The user timer runs a verified live backup every night at 02:30. It invokes the
deployed application:

```sh
"$HOME/Deployments/Panels/current/app/bin/panels" \
  environment backup-current \
  --source-db "$HOME/Deployments/Panels/current/data/planner.db" \
  --backup-dir "$HOME/Deployments/Panels/current/data/backups" \
  --current-app "$HOME/Deployments/Panels/current/app"
```

Install `panels-db-backup.service` and `panels-db-backup.timer` in
`~/.config/systemd/user/`, then run:

```sh
systemctl --user daemon-reload
systemctl --user enable --now panels-db-backup.timer
systemctl --user start panels-db-backup.service
systemctl --user status panels-db-backup.service
```

## Inspect

```sh
find "$HOME/Deployments/Panels/current/data/backups" \
  -maxdepth 1 -type d -name 'snapshot-*' -print | sort
cat "$SNAPSHOT/metadata.json"
```

Only snapshots with verified metadata and matching checksums are eligible for restore.
Successful backups keep only the three newest verified snapshots.
New snapshots cover the database, `worker-settings/`, `skills/` and
`connections/connect.sqlite`. They do not include the `files/` tree or
`connection-secrets/key`. Legacy snapshots can include captured artifacts, and
restore brings them back. The code is in `server/environments/backup/`.

## Verify recovery on isolated copies

This is a proof of recovery, not a production restore. Use a copied snapshot and a
scratch destination with its own database, files, settings, skills, logs, locks,
sockets, provider homes, and available loopback port. Use test mode to prevent
worker dispatch from restored records. Never target the live database, files tree,
or service, and never stop production for this check.

Restore the copied snapshot into that stopped scratch destination:

```sh
staff environment restore \
  --snapshot "$COPIED_SNAPSHOT" \
  --destination-db "$SCRATCH_ROOT/planner.db" \
  --live-stopped
```

Start the application against the restored scratch database with all runtime paths
pointing into the scratch environment. Confirm health and read a known database
record, then stop the scratch application. Repeat for a new snapshot and an
independently prepared legacy snapshot that includes artifacts. Confirm the legacy
artifacts are recovered. For a new snapshot, confirm any preexisting scratch
`files/` tree remains untouched; on an empty destination, missing artifact links or
uploads are expected, but application startup and record reads must still succeed.

## Operator production restore

Use this separate procedure only for an intended production recovery.
Select a verified snapshot. The commands stop the timers first, then a backup or a cleanup that
runs, then live. They start live and the timers only after a complete restore. Confirm that no other
Regular Staff process uses the database.

```sh
systemctl --user stop panels-db-backup.timer panels-maintenance.timer &&
systemctl --user stop panels-db-backup.service panels-maintenance.service panels-live.service &&
"$HOME/Deployments/Panels/current/app/bin/panels-launcher" environment restore \
  --snapshot "$SNAPSHOT" \
  --destination-db "$HOME/Deployments/Panels/current/data/planner.db" \
  --live-stopped &&
systemctl --user start panels-live.service panels-db-backup.timer panels-maintenance.timer
```

If the restore fails, it puts the earlier files back, and live and the timers stay stopped. Read the
message. If it says that the earlier files are not back in place, or if the computer stopped during
the restore, run the same command again. Until then live refuses to start, and a backup or a takeover
changes nothing. If the message does not say that, the home from before is complete. You can start it
again with the last command.

Check the local health endpoint and a known record. A new snapshot leaves the live
`files/` tree untouched. A legacy snapshot that captured it restores that content.
If the check fails, stop live again and select another snapshot.

The snapshot can be from before a move of the home. The command keeps the present move number,
address and home machine, so machines connect again with no extra step. A home that moved away stays
moved. If the command warns that it could not keep the move number and address, machines and apps can
refuse the home. If they do, use the steps below.

### Machines that refuse the home after a restore

The machine code logs `This server has an older move number.` Use these steps only if this copy must
be your home from now on.

1. Stop every other copy of this home, also on another computer. A copy that still runs loses each
   machine that changes over.
2. Stop this home, its own machine code and its timers. Run the command in the account that runs Regular Staff:

   ```sh
   systemctl --user stop panels-db-backup.timer panels-maintenance.timer &&
   systemctl --user stop panels-db-backup.service panels-maintenance.service panels-live.service &&
   "$HOME/Deployments/Panels/current/app/bin/panels-launcher" environment take-over-machines \
     --database "$HOME/Deployments/Panels/current/data/planner.db" \
     --live-stopped --yes
   ```

   Without `--yes`, the command only says what it does. If it does not find the machine code of this
   home, it changes nothing and says so.
3. Start this home, its machine code and its timers. At the same address, the joined machines connect with no
   step on them.
4. At a new address, copy the line from Settings → Machines for each joined machine, and run it on
   that machine.

The computer that runs the command is now the home's own machine. If the earlier home machine is lost
and is still in Settings → Machines, open its page and say that it is gone, to move its Tickets.

The restore keeps the logins in `connections/` if the key in `connection-secrets/key` opens
them. It takes the copy from the snapshot only if they are missing or cannot be read. If you
also go back to an older release by hand, move `connections/` aside before the restore, because
the older release cannot always read what the newer one wrote.

### A machine that the home refuses after a restore

When the credential of another machine was replaced after the snapshot, the restored home knows only
the old one and
refuses the machine. Messages to its agents wait. The machine needs a new credential. It keeps its
ID, its Tickets and its folders. Do not join it again: a join refuses an existing installation.

1. Ask The Boss to run these commands. On a home with trusted sign-in, a terminal without an agent
   identity is refused, also over Tailscale, and the apps have no button for it. `staff machine
   list` shows the machine ID.

   ```sh
   umask 077
   staff machine replace-credential MACHINE_ID --json > replacement-credential.json
   ```

   The command replaces the credential each time, and it shows the new one only once.
   The Boss must run on a machine that the home accepts.
2. Move the file privately to the machine and keep its mode `0600`.
3. Save the credential and start the machine code again. On a Mac:

   ```sh
   "$HOME/Library/Application Support/RegularStaffMachineProgram/bin/panels" executor credential --file replacement-credential.json
   launchctl kickstart -k "gui/$(id -u)/com.regularstaff.machine"
   ```

   A Mac that did not update since the new names has `com.panels.executor.typescript` in place of `com.regularstaff.machine`.

   On Linux, use the commands in [Linux executor installation](../linux-executor/installation.md).
4. Delete both copies of the file. In Settings → Machines, the machine must be connected.

## Daily local maintenance

`panels-maintenance.service` and `.timer` run
`environment cleanup --apply` as the `vps` user at 03:15. Without `--apply`, the
command is a dry run.

See [docs/backups.md](../../docs/backups.md) for how backups work.
