# Backups

A backup is a small verified snapshot of Regular Staff's record, taken so an operator can return it to a recent state. It holds the database, the worker-settings folder, and the managed skill copies. It runs while Regular Staff is serving, using SQLite's online backup.

## What a snapshot holds

- **The database.** Everything canonical, including the skill history, notification choices, registered devices, and the Web Push identity. Restoring the database keeps registered devices working.
- **Worker settings and managed skills.** Copied beside the database. Regular Staff could rebuild the skill files from the database, but the snapshot keeps them anyway.

It leaves out Ticket files and uploads under `files/`, agent homes, and anything off the host. On a fresh machine those artifacts are simply absent, and the app still starts from the restored database. Off-host copies are not part of this system.

The database and the folders are copied back to back, not at one transactional instant. This is recovery to a recent night, not point-in-time history.

## How snapshots are made and kept

A snapshot is written to a temporary folder and published only after the database integrity check and the file checksums pass. A failure leaves earlier snapshots untouched. A failed integrity check also raises the Regular Staff Backup failed alert: a push, and a message to the Chief when the server is up. See [Notifications](notifications.md). Only the newest few verified snapshots are kept. The nightly timer and the operator command take a full online backup. Each checks the copy itself because the source can change. A mismatch against the installed app record raises a warning but does not prevent the backup. See the [backup and restore commands](../ops/panels-environments/backup-restore.md).

## The update snapshot

Linux and Mac homes take a snapshot only for a database change. [Deployment](deployment.md) checks the release steps and whether the home needs its first machine credential. If neither applies, the installer skips the copy and its checks.

1. When a release becomes available, the home prepares one temporary copy if space permits. The update can also take this copy at the press.
2. After the stop, the installer compares every block and replaces all differences. In parallel it runs SQLite’s full integrity check and computes SHA-256 on the stopped database. It rereads the final copy and requires the same checksum. All checks must pass before the first database change. On failure, the old app starts again.
3. After health passes, the installer checks the snapshot against the saved checksum and then applies retention. A mismatch disqualifies the copy and raises the Backup failed alert. The next update waits for the installer to finish.

## Restore

Restore runs only while the service is stopped. It validates the whole snapshot before it touches anything, then replaces the database and swaps in each folder the snapshot holds. Each step undoes itself if it fails, but the restore as a whole is not one transaction. It restores only the folders the snapshot lists, so a new snapshot leaves an existing `files/` tree alone.

Deployment's own recovery, including the next start after an installer was killed mid-install, uses a snapshot only before the new app is proven. After that, nothing rewinds data automatically. Going back by hand after a schema step needs that update's snapshot, because the previous app refuses a database at a different revision. Data written after the step is lost. Any other restore is a deliberate operator act. Prove a snapshot on isolated copies, never on live, and never stop production just to check that a snapshot opens. The steps are in [ops/panels-environments/backup-restore.md](../ops/panels-environments/backup-restore.md).

## Decisions that shape it

- Verified or nothing: a snapshot exists only after its checks pass. The update snapshot finishes its last check after the home serves again.
- The record, not the artifacts. Uploads and Ticket files are outside the snapshot and outside app replacement.
- Restore is offline and validates first.

## Code

- `server/environments/backup/`: capture, verification, retention, and restore.
- The `environment backup`, `backup-current`, and `restore` commands in `server/environments/cli.ts`.
- `ops/panels-environments/panels-db-backup.*`: the Linux nightly unit.
- [Mac source installation](../ops/mac-home/installation.md): the login-session backup schedule and isolated restore procedure.

_Last verified: 2026-11-26._
