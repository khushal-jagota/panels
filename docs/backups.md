# Backups

A backup is a verified snapshot of Regular Staff's database, worker settings, managed skills and the encrypted logins of [connected services](connections.md). An operator can use it to return to a recent state. It is taken while the server runs, every night and on demand.

## What a snapshot holds

The database includes skill history, notification choices, registered devices and the Web Push identity. It also holds a copy of [the memory](memory.md#files-backup-and-restore), without its search key. A snapshot does not hold the connections key. The key is only on the live home, so without it each account needs a new sign-in and each saved key needs its value again ([Connections](connections.md#files-and-the-key)). A snapshot also does not hold Ticket files, uploads, agent homes or anything outside this host. It stays on the same host, so it does not protect against loss of that machine.

The database and folders are copied one after the other, not at one instant. Retention keeps the three newest verified snapshots under `data/backups`. A damaged snapshot does not count toward the three. Each run checks older snapshots once and uses the same results for status or cleanup. Before deletion, retention checks that the files have not changed. Manual restore checks the selected snapshot again. A failed database integrity check alerts the owner and the Chief. See [Notifications](notifications.md).

## The update snapshot

An update needs a way back when it changes the database, including the first machine enrollment of an older home. It prepares a copy while the home serves. At the stop SQLite brings the copy up to date from its write-ahead log (WAL). The installer syncs the copy and its managed files before it records the snapshot. See [Deployment](deployment.md).

An update copy uses the local format `panels-update-v1`. Restore checks the recorded database length and the managed file manifest. It cannot detect a change that leaves the database the same size. There is no database digest or full database health check in an update, including automatic rollback. Silent disk damage can go unnoticed. Nightly and on-demand backups still check SQLite integrity, hash the database and use `panels-backup-v2`.

After the home answers, the installer keeps the latest usable update copy separately from the three verified backups. Nightly and on-demand backups also trim older update copies when no update or recovery is pending. A return after a failed update does not overwrite the original database. It stays beside the restored one as `<database>.before-<snapshot>`, with its log. If the restored copy is damaged, that file is the second way back: stop the service, then open it with a release that knows its revision. The nightly backup removes it when it removes the copy of that snapshot. Until then a failed update can need the space of two more databases. Copies that fail validation stay for investigation. Use a release that understands the local format to restore it. Earlier releases ignore these copies and refuse to restore them.

## Restore

Restore only while the service is stopped. A manual restore checks database integrity and copies the database and the folders that the snapshot lists beside the home. Then it replaces them together. If a replacement fails, it puts the whole earlier set back. This needs free space for a full second copy of the database and those folders. The logins of connected services stay as they are on the home if they open, because they are newer. The next start checks each connected account. The memory loads its copy when the server starts. A return after a failed update leaves the memory alone. See [Connections](connections.md#the-logins-and-the-key).

**An unfinished manual restore blocks its home.** Before the first replacement, the restore writes `unfinished-restore.json` beside the database. It names each earlier file, and goes away when the restore is complete or undone. If the computer stops in between, the files can be of two different times. While the record exists, the server refuses to start before it opens the database, and `backup`, `backup-current` and `take-over-machines` change nothing. Each of them prints the restore command to run again. That command first puts the earlier files back, so a retry that fails leaves the last complete home. If the record is damaged, each of these commands and the restore refuse and change nothing, because its paths choose what an undo removes. A return after a failed update writes no such record and works as before. If an interrupted update also waits, it recovers at the first start after the manual restore.

**A restore does not move the home back.** The database also says where the home is: its move number, its address, whether it moved away, and which machine is the home. Machines and apps refuse a home whose move number is lower than the one they saw. So `panels environment restore` reads this place from the database that it replaces, and puts it into the restored copy before the copy replaces that database. The entry and the credential of the home's own machine stay too, because the backup can be older than that machine. A home that moved away stays moved.

The place in the backup stays in these cases:

- The folder has no database, or it has the database of another home.
- The present home is active and the backup has a higher move number. This repairs a home that got an old number from an earlier restore.
- The present place cannot be read, or the backup is from before homes had an identity. The restore continues and prints a warning, because machines and apps can then refuse the home. The warning names the command below.

An update that goes back restores its snapshot exactly.

**A person can take the machines over.** A restore cannot always keep the place of the home: its machine is lost, its database cannot be read, or an earlier version restored an old backup. The machines then refuse the restored home. `panels environment take-over-machines` says "this is my home now", on the stopped home. It gives the home a move number from the present time in seconds, always above the last number that the database and the machine code of this computer know. It also clears the old address and makes this computer the home's own machine. A restore or a start never does this. The person must first stop every other copy of the home, because a copy that still runs loses each machine that changes over. The command changes nothing without `--yes`. The [runbook](../ops/panels-environments/backup-restore.md#machines-that-refuse-the-home-after-a-restore) gives the steps.

The command does not bring back Ticket files or agent folders of a lost computer. The restored home also does not know a machine that joined after the backup.

**New work after a restore.** A restored home counts its commands on from the backup, so a machine can already be past the numbers of new work. When the machine asks for work, the home gives the waiting work new numbers in the same order. This holds for every kind of restore.

The previous app refuses a database at a different schema revision. To go back by hand after a schema step, you need that update's snapshot, and **data written after the step is lost**.

A snapshot can be older than the present credential of another machine. The home then refuses that machine until it has a new credential. The machine keeps its Tickets and folders.

Test a snapshot on isolated copies, never on live, and never stop production for the test.

## Commands and code

- [Backup and restore runbook](../ops/panels-environments/backup-restore.md).
- [Mac source installation](../ops/mac-home/installation.md): the Mac backup schedule.
- `server/environments/backup/`: capture, verification and restore. `unfinished_restore.ts` holds the record of a manual restore.
- [Backups](../web/site/docs/backups.md): the public guide to a copy of the whole folder, which no command makes.
- `server/server_link/home_place.ts`: the place of the home that a restore keeps.
- `server/server_link/take_over.ts`: how a person takes the machines over.
- `server/environments/cli.ts`: the `environment backup`, `backup-current`, `restore` and `take-over-machines` commands.
- `ops/panels-environments/panels-db-backup.*`: the Linux nightly unit.
