# Backups

A backup is a verified snapshot of Regular Staff's database, worker settings, managed skills and the encrypted logins of [connected services](connections.md). An operator can use it to return to a recent state. It is taken while the server runs, every night and on demand.

## What a snapshot holds

The database includes skill history, notification choices, registered devices and the Web Push identity. A snapshot does not hold the connections key. The key is only on the live home, so without it each account needs a new sign-in and each saved key needs its value again ([Connections](connections.md#files-and-the-key)). A snapshot also does not hold Ticket files, uploads, agent homes or anything outside this host. It stays on the same host, so it does not protect against loss of that machine.

The database and folders are copied one after the other, not at one instant. Retention keeps the three newest verified snapshots under `data/backups`. A damaged snapshot does not count toward the three. Each run checks older snapshots once and uses the same results for status or cleanup. Before deletion, retention checks that the files have not changed. Restore always verifies the selected snapshot again. A failed database integrity check alerts the owner and the Chief. See [Notifications](notifications.md).

## The update snapshot

An update takes its own snapshot when it must change the database. The first machine enrollment of an older home also needs one. See [Deployment](deployment.md).

## Restore

Restore only while the service is stopped. It checks the whole snapshot, then replaces the database and the folders that the snapshot lists. It is not one transaction. The logins of connected services stay as they are on the home if they open, because they are newer. The next start checks each connected account. See [Connections](connections.md#the-logins-and-the-key).

**A restore does not move the home back.** The database also says where the home is: its move number, its address, whether it moved away, and which machine is the home. Machines and apps refuse a home whose move number is lower than the one they saw. So `panels environment restore` reads this place from the database that it replaces, and puts it into the restored copy before the copy replaces that database. The entry and the credential of the home's own machine stay too, because the backup can be older than that machine. A home that moved away stays moved.

The place in the backup stays in these cases:

- The folder has no database, or it has the database of another home.
- The present home is active and the backup has a higher move number. This repairs a home that got an old number from an earlier restore.
- The present place cannot be read, or the backup is from before homes had an identity. The restore continues and prints a warning, because machines and apps can then refuse the home. A backup from after the last move does not have this problem.

An update that goes back restores its snapshot exactly.

The previous app refuses a database at a different schema revision. To go back by hand after a schema step, you need that update's snapshot, and **data written after the step is lost**.

A snapshot can be older than the present credential of another machine. The home then refuses that machine until it has a new credential. The machine keeps its Tickets and folders.

Test a snapshot on isolated copies, never on live, and never stop production for the test.

## Commands and code

- [Backup and restore runbook](../ops/panels-environments/backup-restore.md).
- [Mac source installation](../ops/mac-home/installation.md): the Mac backup schedule.
- `server/environments/backup/`: capture, verification and restore.
- `server/server_link/home_place.ts`: the place of the home that a restore keeps.
- `server/environments/cli.ts`: the `environment backup`, `backup-current` and `restore` commands.
- `ops/panels-environments/panels-db-backup.*`: the Linux nightly unit.
