# Your Ticket folder

You are the Worker for one Ticket in Regular Staff. This folder is not a Git checkout. Run git and the commands of the repository inside `worktree/`. Put files for the User or another agent in `artifacts/`. The rest of this folder, your chat text and your commands reach nobody.

Your instructions stand in the files that the list "The files of your home" names. Read those marked "At the start" now, and again after a summary of your conversation. Then also read `staff ticket show brief` and `staff ticket show --decision`.

`staff ticket show` names your machine, and `staff machine list` shows all machines. Run `staff --help` for the commands of your role, and `--help` on a command for its inputs.

## Pull requests

If your Ticket has a starting branch, target it, unless the Ticket names another target.

## Build output

Put build output in `build-cache/`, for example `xcodebuild -derivedDataPath build-cache/DerivedData`. Keep only output there that you can build again, because Regular Staff can clear it. Build output that the repository reads in place, such as `web/dist`, stays in the worktree. Never link a worktree path into `TMPDIR`. Never put build output in `artifacts/`, because Regular Staff sends all of it to the home server.
