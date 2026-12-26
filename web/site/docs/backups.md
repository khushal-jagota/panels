---
description: What Regular Staff saves each night, and what you must keep yourself.
---
Each night Regular Staff saves a copy of its record, which can repair a damaged record. For a lost computer, you need your own copy of the Regular Staff folder. With it, you can bring your work back on a new one.

## What happens by itself

Your computer makes the copy at night. You do nothing. Regular Staff checks each copy and keeps the newest three.

An [[Install it|update]] can also make a copy, and that copy counts in the three. So the oldest copy can be less than three days old.

If a new copy fails its check, Regular Staff does not keep it, and sends you a **Backup failed** [[Notifications|notification]].

## What a copy brings back

A copy brings back:

- your [[Tickets]], their [[Stages|stages]] and the text of each result
- what you and your agents said
- your [[Managers]] and your settings
- your [[Schedules|schedules and scripts]]
- the skills of your agents

A copy does not bring back:

- the files of a Ticket, such as pictures and documents
- the files that you attached to messages
- the notes and files that Managers and The Boss keep
- your code
- the sign-ins of your AI accounts
- on a new computer, the accounts and keys that you saved in [[Connections]] (a copy of the whole Regular Staff folder does bring them back)

## If your record is damaged

You see a **Backup failed** notification, or work that was there is gone or does not open.

**Change nothing, and ask first.** Do not move, delete or replace any file in the Regular Staff folder. Write to us on the [support page](https://github.com/khushal-jagota/panels/issues) and say what you see. The page is public, so leave out private things and do not attach your files.

Going back to a copy is a repair, not an undo. The record returns to the time of the copy, and you lose what you and your agents wrote in it after that. Regular Staff must be stopped while this happens.

## Keep a copy for a new computer

The nightly copies are on the same computer as your work. So keep a copy of the whole Regular Staff folder somewhere else.

- On a Mac, the folder is `~/Library/Application Support/PanelsHome`. Include it in your usual backup, for example Time Machine.
- On a Linux server that you set up as in [[Install it]], the folder is `/home/panels/.local/share/panels-home`. These commands stop Regular Staff, put the folder into one file, and start it again. Your agents do not work while it is stopped.

```sh
sudo systemctl --user -M panels@ stop com.panels.home.service com.panels.home.machine.service
sudo tar -C /home/panels/.local/share/panels-home -cf regular-staff.tar .
sudo systemctl --user -M panels@ start com.panels.home.service com.panels.home.machine.service
```

Keep the copy as safe as the computer itself, because it holds your keys and sign-ins. Your code is not in it, so push your code to GitHub or another place. Regular Staff removes the files of a [[Tickets|Ticket]] seven days after it ends, so save the ones that you want to keep.

## Move to a new Linux server

These steps bring back your Tickets and their files, your Managers and their notes, your saved keys and your joined machines. Sign in again if an account asks for it. Use your copy of the whole folder, because a nightly copy alone is not enough for a new computer. These steps are tested on Linux, not on a Mac.

1. Make sure that you have your copy, and that the old server is off.
2. In Tailscale, remove the old server.
3. Give the new server the same name as the old one, and [[Install it|install Regular Staff]]. The address then stays the same.
4. Copy `regular-staff.tar` to the new server.
5. Put your folder in the place of the new one:

```sh
sudo systemctl --user -M panels@ stop com.panels.home.service com.panels.home.machine.service
sudo mv /home/panels/.local/share/panels-home /home/panels/.local/share/panels-home.new
sudo mkdir -m 700 /home/panels/.local/share/panels-home
sudo tar -C /home/panels/.local/share/panels-home -xpf regular-staff.tar
sudo chown -R panels:panels /home/panels/.local/share/panels-home
sudo systemctl --user -M panels@ daemon-reload
sudo systemctl --user -M panels@ start com.panels.home.service com.panels.home.machine.service
```

After a minute, open your address. Your joined machines connect by themselves.

### If the new server has another name

The setup prints a new address. Put it in Regular Staff before you open it:

1. Run `sudo systemctl --user -M panels@ stop com.panels.home.service com.panels.home.machine.service`.
2. Open `/home/panels/.local/share/panels-home/data/config.yaml` as root, for example with `sudo nano`. Change the address after `trusted_ingress_canonical_origin` to the new one, and save.
3. Run `sudo systemctl --user -M panels@ start com.panels.home.service com.panels.home.machine.service`.
4. In Settings, open **Machines**. For each joined machine, copy the line that it shows and run it on that machine.
