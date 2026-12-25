---
description: What Regular Staff saves each night, and what you must keep yourself.
---
Each night Regular Staff saves a copy of its record. A copy can repair a damaged record. It cannot help if you lose the computer, and it does not hold your files or your code. Those are yours to keep.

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
- the accounts and keys that you saved in [[Connections]], if you move to a new computer.

## If your record is damaged

You see a **Backup failed** notification, or work that was there is gone or does not open.

**Change nothing, and ask first.** Do not move, delete or replace any file in the Regular Staff folder. Write to us on the [support page](https://github.com/khushal-jagota/panels/issues) and say what you see. The page is public, so leave out private things and do not attach your files.

Going back to a copy is a repair, not an undo. The record returns to the time of the copy, and you lose what you and your agents wrote in it after that. Regular Staff must be stopped while this happens.

## If you lose the computer

The copies are on the same computer as your work. If you lose it or it breaks, they go with it.

Keep a second copy somewhere else. We have no tested steps yet to bring Regular Staff back on a new computer.

## What to do

1. **Include the Regular Staff folder in your usual backup**, for example Time Machine on a Mac. The folder holds your record, the nightly copies and the files of your work. On a Mac it is `~/Library/Application Support/PanelsHome`. On a Linux server it is `~/.local/share/panels-home`. Keep this copy as safe as the computer itself, because it can hold your keys and sign-ins.
2. **Push your code** to GitHub, or to another place that is not this computer.
3. **Save a file that you want to keep** in a place of your own. Regular Staff removes the files of a [[Tickets|Ticket]] seven days after it ends.

If you use [[More machines|a second machine]], the code on it is on that machine. Push it too.
