---
description: Regular Staff saves your record each night. One folder in your usual backup brings back the rest.
---
Regular Staff saves a copy of its record each night, by itself. Put its folder in your usual backup too, and you can go on with your work on a new computer.

## What happens by itself

Regular Staff makes the copy at night, checks it and keeps the newest three. You do nothing.

An [[Install it|update]] can also make a copy, and that copy counts in the three. So the oldest copy can be less than three days old.

If a new copy fails its check, Regular Staff does not keep it, and sends you a **Backup failed** [[Notifications|notification]].

## What the nightly copy holds

- your [[Tickets]], their [[Stages|stages]] and the text of each result
- what you and your agents said
- your [[Managers]] and your settings
- your [[Schedules|schedules and scripts]]
- the skills of your agents, and [[Your skills|your own]]

## What the whole folder adds

[Your own copy of the Regular Staff folder](#keep-a-copy-for-a-new-computer) holds all of that, and also:

- the files of a Ticket, such as pictures and documents
- the files that you attached to messages
- the notes and files that Managers and The Boss keep
- the accounts and keys that you saved in [[Connections]], also for a new computer

Two things come back in their own way: push your code to GitHub, and sign in to your AI accounts again.

## If your record is damaged

You see a **Backup failed** notification, or work that was there is gone or does not open.

**Change nothing, and ask first.** Do not move, delete or replace any file in the Regular Staff folder. Write to us on the [support page](https://github.com/regularstaff/regular-staff/issues) and say what you see. The page is public, so leave out private things and do not attach your files.

Going back to a copy is a repair, not an undo. The record returns to the time of the copy, and you lose what you and your agents wrote in it after that. Regular Staff must be stopped while this happens.

## Keep a copy for a new computer

The nightly copies are next to your work, on the same computer. A copy of the whole Regular Staff folder, somewhere else, lets you go on if that computer is lost.

- On a Mac, the folder is `RegularStaff` in `~/Library/Application Support`. If you do not see it there, it is called `PanelsHome`. Include it in your usual backup, for example Time Machine.
- In the cloud, on a server that you set up as in [[Install it]], a few commands put the folder into one file.

First tell the server which names your Regular Staff uses. Run `ls /home` there. If it shows `regularstaff`, run this line:

```sh
NAME=regularstaff FOLDER=/home/regularstaff/.local/share/regular-staff-home SERVICE=com.regularstaff.home
```

If it shows `panels`, you set up the server with an earlier version. An update can have given its folder a new name. Run `sudo ls /home/panels/.local/share`. If that shows `regular-staff-home`, run this line:

```sh
NAME=panels FOLDER=/home/panels/.local/share/regular-staff-home SERVICE=com.regularstaff.home
```

If it shows only `panels-home`, run this line:

```sh
NAME=panels FOLDER=/home/panels/.local/share/panels-home SERVICE=com.panels.home
```

Then, in the same window, paste all of these lines at once. Do not do this during an [[Install it|update]]. Your agents do not work until the copy is ready.

```sh
(
set -eu
: "$NAME" "$FOLDER" "$SERVICE"
units() { sudo systemctl --user -M "$NAME@" "$@"; }
new=$(mktemp ./regular-staff-backup.XXXXXX)
stopped=
finish() {
  rm -f "$new"
  if [ -n "$stopped" ]; then units start $stopped; fi
}
trap finish EXIT
for unit in $SERVICE.service $SERVICE.machine.service $SERVICE.backup.timer $SERVICE.maintenance.timer $SERVICE.stall-watchdog.timer; do
  state=$(units show --property=ActiveState --value $unit)
  case $state in inactive|failed) ;; *) stopped="$stopped $unit" ;; esac
done
units stop "$SERVICE.*.timer"
units stop "$SERVICE.*.service" $SERVICE.service
sudo test -s "$FOLDER/data/planner.db"
if sudo test -e "$FOLDER/data/unfinished-restore.json"; then
  echo "A restore of this home did not finish. Run that restore again first."
  exit 1
fi
sudo tar -C "$FOLDER" -czf - . > "$new"
sudo tar -C "$FOLDER" -dzf - < "$new"
sync "$new"
mv -T "$new" regular-staff-backup.tar.gz
echo "The copy is complete."
)
```

The commands stop Regular Staff and its nightly jobs, also a backup that runs at that moment. They write a new file and compare it with the folder. Only then does it replace the last `regular-staff-backup.tar.gz`. If a step fails, you do not see **The copy is complete.**, and your last copy stays as it was. In both cases, the commands start again only what they stopped. If Regular Staff was already stopped, it stays stopped. Only your account on the server can open the file.

If your connection breaks in the middle, Regular Staff can stay stopped. Sign in again and run the line with your names. If you are not in the middle of [a move](#move-to-a-new-server), start it with this command:

```sh
sudo systemctl --user -M $NAME@ start $SERVICE.service $SERVICE.machine.service $SERVICE.backup.timer $SERVICE.maintenance.timer $SERVICE.stall-watchdog.timer
```

Keep the copy as safe as the computer itself, because it holds your keys and sign-ins. Your code is not in it, so push your code to GitHub or another place. Regular Staff removes the files of a [[Tickets|Ticket]] seven days after it ends, so save the ones that you want to keep.

## Move to a new server

These steps bring back your Tickets and their files, your Managers and their notes, your saved keys and your joined machines. Sign in again if an account asks for it. Use your copy of the whole folder, because a nightly copy alone is not enough for a new computer. The copy goes back under the same names that it had on the old server. These steps are for Linux.

If this restored home will replace the old one, stop all other copies and follow the [`take-over-machines`](#take-over-machines) instructions before reconnecting.

1. Make sure that you have your copy, and that the old server is off.
2. In Tailscale, remove the old server.
3. Take a new server that has no Regular Staff yet, and give it the same name as the old one. The address then stays the same.
4. If the old server showed `panels` in `/home`, run these two commands on the new server before you install. The setup then uses the same names again. If your copy comes from a folder with the name `regular-staff-home`, write that name in place of `panels-home`. If the old server showed `regularstaff`, go on with step 5.

   ```sh
   sudo useradd --create-home --shell /bin/bash panels
   sudo -u panels mkdir -p /home/panels/.local/share/panels-home
   ```

5. [[Install it|Install Regular Staff]] on the new server.
6. Copy your file to the new server. It is `regular-staff-backup.tar.gz`, or `regular-staff.tar` if you made it with an earlier version of this page.
7. On the new server, run the line with your names from [the part above](#keep-a-copy-for-a-new-computer). Then, in the same window, name the one file that you want to use. For `regular-staff-backup.tar.gz`, run this line:

   ```sh
   COPY=regular-staff-backup.tar.gz
   ```

   For `regular-staff.tar`, run this line instead. That older file has no check of its own, so the next step can miss damage in it.

   ```sh
   COPY=regular-staff.tar
   ```

8. In the same window, paste all of these lines at once. They use only the file that you named, and do not change it.

   ```sh
   (
   set -eu
   : "$NAME" "$FOLDER" "$SERVICE" "$COPY"
   units() { sudo systemctl --user -M "$NAME@" "$@"; }
   if ! test -f "$COPY"; then echo "There is no file $COPY here. Nothing was changed."; exit 1; fi
   case $COPY in *.gz) unzip=-z ;; *) unzip= ;; esac
   echo "This uses the file $COPY."
   now=$(date +%Y%m%d-%H%M%S)
   new=$FOLDER.new-$now
   old=$FOLDER.before-$now
   in_place=
   stopped=
   finish() {
     if sudo test -e "$old" && ! sudo test -e "$FOLDER"; then sudo mv -T "$old" "$FOLDER"; fi
     sudo rm -rf "$new"
     if [ -z "$in_place" ] && sudo test -e "$FOLDER"; then
       echo "The copy was not put in place. The folder from before is still there."
       if [ -n "$stopped" ]; then units start $stopped; fi
     fi
   }
   sudo test ! -e "$old"
   sudo mkdir -m 700 "$new"
   trap finish EXIT
   sudo tar -C "$new" $unzip -xpf - < "$COPY"
   sudo tar -C "$new" $unzip -df - < "$COPY"
   sudo test -s "$new/data/planner.db"
   sudo test -x "$new/app/bin/panels-launcher"
   if sudo test -e "$new/data/unfinished-restore.json"; then
     echo "This copy holds a restore that did not finish. Use another copy."
     exit 1
   fi
   sudo chown -R "$NAME:$NAME" "$new"
   sudo sync
   for unit in $SERVICE.service $SERVICE.machine.service $SERVICE.backup.timer $SERVICE.maintenance.timer $SERVICE.stall-watchdog.timer; do
     state=$(units show --property=ActiveState --value $unit)
     case $state in inactive|failed) ;; *) stopped="$stopped $unit" ;; esac
   done
   units stop "$SERVICE.*.timer"
   units stop "$SERVICE.*.service" $SERVICE.service
   sudo mv -T "$FOLDER" "$old"
   sudo mv -T "$new" "$FOLDER"
   in_place=yes
   units daemon-reload
   echo "Your folder is in place, and Regular Staff is still stopped."
   echo "The folder from before is $old."
   )
   ```

9. If you see **Your folder is in place**, go on with [the machines](#take-over-machines). That part also starts Regular Staff.

The commands unpack and check the copy beside the present folder. A damaged copy changes nothing. If the change of the two folders fails, the folder from before comes back. After a failure, the commands start again only what they stopped. So a home that waits for its takeover stays stopped, also when you try again. An older folder from an earlier try stays too, because each one has the time in its name.

### If the new server has another name

The setup prints a new address. Put it in Regular Staff while it is still stopped, in the same window as before. Run `sudo nano $FOLDER/data/config.yaml`. Change the address after `trusted_ingress_canonical_origin` to the new one, and save.

## Take over machines

A restore brings back your files. A takeover brings back no files. It tells your machines that this server is their home from now on, so they refuse each older copy. You need it when this server replaces another one. On the same server, if the whole folder comes from before the last move or takeover, follow all four steps. If it comes from after the last move or takeover, or the home has never moved or changed hands, go straight to step 4.

1. Stop every other copy of this home, also on another computer. A copy that still runs loses each machine that changes over.
2. Keep Regular Staff stopped on this server. In the same window as before, run this command. It changes nothing, and says what a takeover does:

   ```sh
   sudo -H -u $NAME env -C / $FOLDER/app/bin/panels-launcher environment take-over-machines --database $FOLDER/data/planner.db --live-stopped
   ```

3. If that is what you want, confirm it with `--yes`:

   ```sh
   sudo -H -u $NAME env -C / $FOLDER/app/bin/panels-launcher environment take-over-machines --database $FOLDER/data/planner.db --live-stopped --yes
   ```

4. If no takeover is needed, or if the command says **This is the home now**, start Regular Staff:

   ```sh
   sudo systemctl --user -M $NAME@ start $SERVICE.service $SERVICE.machine.service $SERVICE.backup.timer $SERVICE.maintenance.timer $SERVICE.stall-watchdog.timer
   ```

After a minute, open your address. At the same address, your joined machines connect by themselves. At a new address, open **Machines** in Settings. For each joined machine, copy the line that it shows and run it on that machine.

## Go back to the folder from before

Use this if the restored folder does not work, or if the server stopped in the middle of step 8. If it stopped between the two changes, there is no folder in the usual place. Regular Staff then cannot start, because its program is in that folder too. So it does not start an empty home. Run the line with your names again, and then paste all of these lines at once. Run them only once, because they take the newest folder from before.

```sh
(
set -eu
: "$NAME" "$FOLDER" "$SERVICE"
units() { sudo systemctl --user -M "$NAME@" "$@"; }
old=$(sudo sh -c 'ls -d "$1".before-*' sh "$FOLDER" | tail -n 1)
test -n "$old"
units stop "$SERVICE.*.timer"
units stop "$SERVICE.*.service" $SERVICE.service
if sudo test -e "$FOLDER"; then sudo mv -T "$FOLDER" "$FOLDER.failed-$(date +%Y%m%d-%H%M%S)"; fi
sudo mv -T "$old" "$FOLDER"
units start $SERVICE.service $SERVICE.machine.service $SERVICE.backup.timer $SERVICE.maintenance.timer $SERVICE.stall-watchdog.timer
echo "The folder from before is back."
)
```

If you did a takeover with the restored folder, your joined machines do not accept this older one yet. Stop Regular Staff again with this command, and then follow all four steps of [Take over machines](#take-over-machines):

```sh
sudo systemctl --user -M $NAME@ stop "$SERVICE.*.timer" "$SERVICE.*.service" $SERVICE.service
```

When all is well, delete the folders beside it that have `.before-`, `.new-` or `.failed-` in their names. They hold your keys and sign-ins too.
