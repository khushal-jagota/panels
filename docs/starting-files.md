# Starting files

An agent gets its instructions as files in its home. The home of a Worker is its Ticket folder. Each kind of agent has its own set of files:

- `worker`: every Worker.
- `worker-type:<worker type>`: the extra files of one Worker type.
- `manager`: every Manager.
- `chief`: The Boss.

A file has a path, a text and a short note that says when the agent reads it, such as "At the start". The code fixes no file name and no subject, so a person can add, rename, change or remove any file. One name has a meaning for the agent programs: each program loads `AGENTS.md` or `CLAUDE.md` by itself.

The server refuses a path that leads out of the home, that leads into the checkout `worktree/`, or that is a file and a folder at the same time.

## What a new agent gets

A machine writes the files when it makes the home, and never again. So an edit reaches only the homes that are new after it, and an agent can change its own files. `AGENTS.md` and `CLAUDE.md` get the same text, and the program adds a list of the files with their notes to both. It adds two notes of its own: one about the shell on a Mac, and one about `logs/` while the memory is off.

A Worker gets the set `worker`, the set of its type, and the stages of its Ticket: `stages/all-stages.md`, and one file for each stage. If two files have one path, the file of the type counts before the file for every Worker. Such a Worker gets no skill that says the same, and its messages name the file of the stage. If its stages change later, a message brings the new text, and the next steps send it to `staff ticket show workflow`.

If a set is empty, its agents start as they did before: with the skills `panels`, `panels-worker`, `panels-manager` and `panels-chief-of-staff`, and a home file from `server/agent_homes/`. A Ticket keeps the way in which its first conversation started. A machine with older code also starts new Workers the old way.

## Edit

In Settings, "Managers and staff" has the files of The Boss, of Managers and of all staff. The page of each task type has the extra files of that type. In a terminal: `staff starting-file list`, `show`, `save`, `rename` and `delete`. Every agent can read the files. Only the User and The Boss can change them.

## A new home

Setup fills the sets of a new Regular Staff from `server/starting_files/seeds/`. Nothing reads the seeds again. A home that gets this system with an update has no sets.

## Code

- `server/starting_files/`: the rows, the rules for a path, the routes and the seeds. `homes.ts` puts one home together, and `stage_files.ts` makes the files of the stages.
- `server/agent_homes/agent_home.ts`: the machine writes the home.
- `ticket_stage_files`: the stages that stand in the files of a Ticket. A Ticket without a row has its guide in its messages.
- `web/src/components/settings/SettingsStartingFiles.svelte`: the editor in Settings.
