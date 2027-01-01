# Starting files

An agent gets its instructions as files in its home. The home of a Worker is its Ticket folder. Each kind of agent has its own set of files:

- `worker`: every Worker.
- `worker-type:<worker type>`: the extra files of one Worker type.
- `manager`: every Manager.
- `chief`: The Boss.

A file has a path, a text and a short note that says when the agent reads it, such as "At the start". The code fixes no file name and no subject, so a person can add, rename, change or remove any file. One name has a meaning for the agent programs: each program loads `AGENTS.md` or `CLAUDE.md` by itself.

The server refuses a path that leads out of the home, that leads into the checkout `worktree/`, or that is a file and a folder at the same time.

## Edit

`staff starting-file list`, `show`, `save`, `rename` and `delete`. Every agent can read the files. Only the User and The Boss can change them.

## A new home

Setup fills the sets of a new Regular Staff from `server/starting_files/seeds/`. Nothing reads the seeds again. A home that gets this system with an update has no sets.

## Code

- `server/starting_files/`: the rows, the rules for a path, the routes and the seeds.
