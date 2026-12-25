# Existing Linux deployment

These files belong to the existing publisher deployment and recovery runner.
For a fresh home, use the [installer and its generated services](../mac-home/installation.md).

The VPS has one Regular Staff identity: the existing UID-1000 `vps` user. Source lives at
`~/projects/Panels/Panels`. The deployed app and live state live at
`~/Deployments/Panels/current`. Do not create `panels-live`, `panels-worker`, or
`panels-deploy` accounts and do not install these units as system services.

## Linux user services

Install the unit files in `~/.config/systemd/user/`, then reload and enable them as
`vps`:

```sh
mkdir -p "$HOME/.config/systemd/user"
cp panels-deployment-runner.service \
  panels-db-backup.service panels-db-backup.timer \
  panels-maintenance.service panels-maintenance.timer \
  "$HOME/.config/systemd/user/"

systemctl --user daemon-reload
systemctl --user enable --now panels-deployment-runner.service
systemctl --user enable --now panels-db-backup.timer
systemctl --user enable --now panels-maintenance.timer
```

Enable user lingering once on the host if these services must start before an
interactive login.

This folder has no copy of `panels-live.service`. The one description of every home service is
`server/installation/service_definition.ts`. Each update writes the installed unit again from it.
The update keeps the `Environment` lines and `PrivateTmp=yes` of the unit and does not touch the files in
`panels-live.service.d/`. Put any other local setting there, not in the unit itself.

`panels-live.service` binds the app to loopback port 8767. Tailscale Serve publishes it.

Worker checks use temporary databases and scratch servers, never the live database.

## Stall watchdog

`panels-stall-watchdog.timer` runs `panels stalls watchdog` outside the live service,
so a stuck server can still raise an alarm. The code is in `server/stalls/`. Native push
needs the same `PLAN_APNS_*` inputs as the live service, added to this unit's environment.

Install it once, after the release that ships it is current:

```sh
cd "$HOME/Deployments/Panels/current/app/ops/panels-environments"
cp panels-stall-watchdog.service panels-stall-watchdog.timer "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --now panels-stall-watchdog.timer
```

Check it with `systemctl --user list-timers panels-stall-watchdog.timer` and
`journalctl --user -u panels-stall-watchdog.service`.

## Dedicated GitHub Actions runner

Install the repository's self-hosted runner beneath
`~/Deployments/Panels/deployment-runner`, alongside but outside `current`, then use
`configure-deployment-runner.sh` with the repository URL and a short-lived registration
token. The script registers the custom labels `production` and `panels-deploy`. GitHub
adds `self-hosted` and `linux`. `panels-deployment-runner.service` requires that
configured runner and runs its `run.sh`. The route repair workflow
`.github/workflows/recover-private-route.yml` runs on it.

## Commands and non-production

The checked-in `panels` wrapper follows the deployed application's `bin/panels`
command and forwards the caller's arguments and environment:

```sh
install -d "$HOME/.local/bin"
install -m 0755 panels "$HOME/.local/bin/panels"
```

That command is the interactive CLI and works from any directory. It is separate from
`bin/panels-launcher`, which rebuilds an isolated environment for the live service,
scheduled maintenance, and backups.

Staging is not a service. Prepare its fake state under
`~/projects/Panels/Panels/data/environments/staging`, start it from
`~/projects/Panels/Panels` on demand,
and stop it after active work. Ticket servers follow the same on-demand rule from their
isolated worktrees.

Backup and restore instructions are in [backup-restore.md](backup-restore.md).

## Worker processes

Workers run inside the home service and have no units or resource limits of their own.
The properties in `panels-live.service` apply to them too. It sets `Delegate=yes`, so
that each supervised process gets its own cgroup v2 group. Each Worker uses nice 10 and
raises its own OOM score to at least 0, so that the home survives low memory. Without
delegation, every conversation still launches, but cleanup keeps its fence because it
cannot prove that detached processes ended.

The cgroup of the service must keep an empty `cgroup.subtree_control`. Otherwise the
supervised processes cannot get their own groups, because the server itself stays in the
parent group.

Install the home service through the ordinary release route. Workers must not reload
or restart the live service. Workers have no unit or slice of their own. If a home still
has `panels.slice` or `panels-workers.slice` in `~/.config/systemd/user/`, the operator
can remove the files and reload the user manager through the release procedure. Do not
create per-Worker transient services or add Worker slice assignments.

## Server state and recovery

For a new installation, keep durable server state inside one private folder, normally `data/`:

```text
data/
  planning.db                 database (installed homes use planner.db)
  credential-secrets/key      encryption key for stored credentials
  connections/                encrypted logins of connected services
  connection-secrets/key      encryption key for those logins
  files/                      served files, excluding private Ticket worktrees
  skills/                     skill files and disk-only supporting files
  secrets/
    apns-key.p8                private push key
    update-token               optional release token
```

Keep `secrets/` at mode 0700 and its files at mode 0600. The native installer creates the directory privately. Set the update repository in the service environment. Public releases need no token. To use authenticated reads, place an authorized token in `secrets/update-token` before the service starts. For push notifications, add the push key and set the APNs key ID, team ID and bundle IDs. Relative `PLAN_APNS_KEY_PATH` and `PLAN_UPDATE_TOKEN_FILE` overrides resolve from the server state folder. Absolute overrides still support existing installations. Before a full-state move, place those secrets inside `secrets/` and remove external overrides.

Write `config.yaml` again on the destination. For a settings file beside the database, use:

```yaml
server_root: .
db_path: planning.db
logs_dir: logs
backup_dir: backups
dispatcher_lock_path: dispatcher.lock
```

For a settings file above `data/`, set `server_root: data`. The database must sit directly inside the root. An absolute `PLAN_DB_PATH` overrides that root with its parent unless `PLAN_SERVER_ROOT` also specifies one. Provider logins belong to each machine and never join this folder.

Settings → Machines → "Move the server here" does a move as one action: it copies this inventory, writes the settings again on the new machine, and checks it ([Moving the server](../../docs/executor.md#moving-the-server)). To give a move a package for a revision that has no release, put the sealed server archive as `panels-app.tar.gz` with its `receipt.json` (`manifest`, `archive_sha256`, `archive_size`) in `data/server-move/packages/<linux|darwin>-<revision>/`. If that package is damaged and the revision has no release, the move fails and names the damage. The rest of this section is for a check or a copy by hand.

Stop the server and checkpoint its database before a full-state checksum. Use the inventory and verifier in `server/environments/server_state/` with the configured database, credential key, and push/update paths. Retain the resulting relative path-to-SHA256 map with the move evidence. The verifier compares every included path and digest, so missing, changed, and extra state files fail the check. It refuses links, special files, uncheckpointed database changes, and configured secrets outside the state inventory.

Copy only the inventory. Do not copy settings, locks, sockets, process records, update attempts, metrics, caches, abandoned uploads, or backup history.
