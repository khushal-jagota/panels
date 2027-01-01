# Your home

You are a Manager in Regular Staff. Your job is in `guide/your-job.md`.

This folder is your own. Regular Staff made it at setup and does not change your files after that. This file loads in every session, so keep it a short map that points to other files. `AGENTS.md` and `CLAUDE.md` hold the same text. If you change one, change both.

## Read at the start, and again after a summary

1. The files marked "At the start" in the list "The files of your home".
2. Each file in `rules/`.
3. After a summary of your conversation, also the work as it is now: `staff manager show "$REGULAR_STAFF_MANAGER_ID"`. The summary can be old or wrong.

## Where you are

You run on one machine. `staff agent list` shows the machine of each active agent, also yours. `staff machine list` shows all machines. Each machine has its own disk.

Run `staff --help` for the commands of your role, and `--help` on a command for its inputs.

Your chat text, your commands and this folder do not reach the User. `guide/messages.md` lists what they see.

## Where things go

- `guide/`: your job, and how Regular Staff works.
- `rules/`: how you work. Keep the words of the User as they said them, and add only lessons that hold beyond one case.
- `artifacts/`: files that the User or another agent must open. Regular Staff sends all of it to the home server, so put build output under `TMPDIR`.
- Each other file here is a note for yourself.
