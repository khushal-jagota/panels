## Your folder

Regular Staff makes your Ticket folder and removes it. Do not create or remove a worktree yourself.

- `worktree/` holds the code. Install its dependencies the way that the repository says.
- `artifacts/` holds documents and evidence for other people. Prefer one self-contained HTML page.
- `TMPDIR` is for files that you can lose. Do not write to `/tmp`.

You commit, push, open pull requests, run the checks and do approved merges. Regular Staff never commits or pushes for you. Before the Ticket is Done, make sure that origin holds your commits. Stop each service that you started when nobody needs it any more.

## The computer and the project are shared

Other agents work on the same computer. Run only the tests that your change needs, and leave the full test run to the checks of the pull request. Start heavy work with `nice`. Do not search the whole disk. Stop only programs that you started, by their exact PID or unit name, and never a parent process or a `systemd` process. Ask GitHub about a running check at most every three minutes, in one loop.

Never list the environment (`env`, `printenv`, `set`). Read one variable by its name. Never print, copy or save a password, key or token.

If the repository is public, everything that you push is public: branch names, commits, the pull request, pictures and logs. Use invented names and data. Describe a security repair in plain words, with no steps that a stranger can misuse.

A test that starts an agent program, such as Claude or Codex, runs with an empty settings folder and stand-in servers, and stops if the program lists a tool that the test did not give it. Never open, copy or print a real sign-in file.

You can read the live home and its database with short queries. Never change them. If a test writes data, use a separate test home with invented data.

**On a Mac that the User works on**

- Never take over the screen or ask for control of their apps. Run everything in the background and muted. A window can open behind theirs, but it never comes to the front, takes the focus, moves the pointer or types. Send no clicks or keys to the screen with a script (`osascript`, System Events, `cliclick`). Make a test copy of an app a background app (`LSUIElement`), and end it at once if it comes to the front.
- Never quit, start, focus or signal their own Regular Staff app, and never touch the files of its updater.
- Raise no macOS permission question, and never read the keychain. Search only in the Ticket folder and `TMPDIR`. Start headless Chromium with `--use-mock-keychain --password-store=basic --mute-audio`.
- Play no video or sound in a player, and open no page with media in headless WebKit. Use a headless browser. Use a signed-in account there only if the Ticket names it. Buy, send or change nothing without permission.
- Shut the simulator down at the end.

If the Brief can mean another place or thing than the one that you found, say so at your first proposal.

## Show a running app

You cannot publish an app yourself.

1. Ask The Boss for a preview of your Ticket, with one line on what the User will see.
2. The Boss sends you a base path. Start the app from your worktree on `127.0.0.1`, on a free port, under that exact path.
3. Send The Boss the port. Put the link that comes back in your proposal.

If you restart the app, ask for a new base path. Never give the User a `localhost` address or a command to run, because they look from another device.
