# AGENTS.md

**Only [Khushal's decisions](docs/invariants.md) are settled. All other text and code here is an agent's choice, and you can question it.** Read the code to learn how a thing works now.

## Map
- `server/`: the TypeScript server (Fastify, SQLite, Node 26). Every home runs it, and each joined machine runs its machine code. `server/main.ts` starts it, `server/core/start.ts` composes it, and `server/areas.ts` lists the areas. An area holds `contracts.ts`, `logic/`, `data/` and `routes.ts`.
- `server/conversation/` runs every conversation. Each agent backend is a package under `server/drivers/`, and `server/drivers/built_in.ts` lists them.
- `server/executor/` connects the home and its machines. `server/environments/` builds, installs and updates releases.
- `server/cli/` is the `staff` command. `server/cli/commands.ts` declares the command tree.
- `web/`: the Svelte app. The server serves its built `web/dist`. `assets/tokens.css` and `assets/app.css` hold the shared styles.
- `ios/`: the iPhone app. `desktop/`: the Electron app, which packs the `web/` screens.
- `docs/` describes each system. [docs/README.md](docs/README.md) is the map. `ops/` holds procedures. [PRINCIPLES.md](PRINCIPLES.md) and [DESIGN.md](DESIGN.md) hold principles.
- `data/` is runtime state and is not in Git: databases, logs, locks and files.
- Skill text is a row in the `managed_skills` table. `server/skills/seeds` seeds only a new database, so an edit there reaches no running agent.
- An agent sees only text that was sent into its conversation as a prompt. A database row, an event or a screen does not reach it.

## Naming and restraint
- **Name things for exactly what they are.** Descriptive beats concise. A name should be self-evident: the ticket's status is `ticket_status`.
- **Everything earns its existence; understand before you extend.** Add nothing without a clear, stated reason: no speculative field, status, guard, or mechanism. When a plan bolts on something that was not asked for, cut it.
- **Write a comment only for a fact that the code cannot show**: an order, a race, a limit, an outside quirk, or a fault that a simple edit brings back. One short sentence is enough. Do not defend a choice in a comment, and do not write that the owner chose something unless you can name his words.

## Database changes
- A schema change is a new step in `server/core/database/schema_steps/`. The installer runs the steps, not the server start.
- A step that builds a table again must create the triggers of that table again. SQLite drops them with the old table, and the schema check does not see it.
- Register each step in [upgrade_assertions.ts](server/environments/updates/installer/testing/upgrade_assertions.ts), with the old state and the expected result.
- Prove each change to stored data in its own pull request, with fictional records.
- A rewrite, move or deletion of files at startup or update, without a schema step, needs its own check. Extend [the release fixtures](server/environments/updates/installer/testing/release_homes.ts).

## Checks
Install only what the task needs. In a Worker, `npm ci` links `node_modules` from a shared read-only cache. Before you edit a file there, replace it with a private copy. `REGULAR_STAFF_NPM_DEPENDENCY_CACHE=off npm ci` installs your own.

```sh
scripts/dev npm --prefix server ci
scripts/dev npm --prefix server run check
scripts/dev npm --prefix server run test -- installation/home.test.ts
scripts/dev npm --prefix web ci
scripts/dev npm --prefix web run check
scripts/dev npm --prefix web run test -- <file>
node server/tools/check_driver_names.ts
node server/core/database/tools/generate_seed.ts --check
```

- `scripts/dev` runs only `npm`, from the checkout root. A server test path is relative to `server/`. A path that starts with `server/` matches no test.
- Format only the files that you changed, from the checkout root: `server/node_modules/.bin/prettier --write server/<file>.ts`. Never run `npm run format` or give prettier a folder. It rewrites JSON fixtures that tests check by hash. `npm --prefix server exec prettier` resolves paths from the root and silently changes nothing.
- Finish the piece of work, then run the narrowest check that proves it.
- Tests run side by side, so a test writes only in its own temporary directory and uses its own port. A test database sits in a private temporary directory.
- For iPhone work, run `ios/scripts/test-offline.sh` and `ios/scripts/test-system-models.sh`, and read [the screen test rules](ios/README.md#permanent-screen-tests-and-one-off-reviews).
- Browser tests run on hosted CI. [tests/e2e/README.md](tests/e2e/README.md) covers them. Each screen or browser test needs its reason in [the test inventory](scripts/test-inventory.json), and a required check verifies the inventory. Add a test only for a failure that no other test catches.
- To try the server, start `server/test_host.ts` with `REGULAR_STAFF_TEST_MODE=1`, as the `railServer` fixture in `tests/e2e/support/server.ts` does. `server/main.ts` in test mode has no conversations or updates. Build `web/dist` as a real folder, because the server refuses a symlink there.
- Tests and checks use the machine's normal agent logins. Never create separate logins, API keys or credential homes.
- **Never launch a changed copy of a signed app.** macOS checks a Developer ID bundle before any app code runs. A launch of a copy with changed files puts a "damaged" dialog on Khushal's screen, and window hiding cannot stop it. Before you launch a signed `Panels.app` or any release bundle on a Mac, run `spctl --assess --type execute -vv` on that exact bundle. If the check fails, do not launch it. To test released code, run stock Electron at the release's Electron version against the release's unpacked app files, with no copy of `Panels.app`. `spctl` rejects stock npm Electron as an ad hoc build, and that is expected. Instead, check that it has no `com.apple.quarantine` attribute, that it is an unchanged npm install at the release's version, and that it runs a plain app folder.

## Worktree and pull requests
- Panels creates the Ticket worktree and removes it. Do not create or remove one. Work there, never in the installed tree. If a write reaches the installed tree, report it and leave it in place.
- Before you use a runtime, run `env | rg '^(PLAN|REGULAR_STAFF)_(DB_PATH|LOGS_DIR|DISPATCHER_LOCK_PATH|SERVER_CONTROL_SOCKET)='` and make sure that each path is in your worktree.
- Pick a free port for a service that you start, and stop the service when you finish.
- Open pull requests into `staging`. Write the final description before you open one, because an edit restarts `typecheck (merged tree)`. Three checks are required: `typecheck (merged tree)`, `server-suite / server (22)` and `web-suite / development tools (ubuntu-24.04)`. When all three pass, merge the pull request and make sure that it merged.
- On staging pull requests, [check selection](scripts/check-scope.mjs) runs the suites that read the changed files, including shared code and test inputs. Unknown changes run all suites, and required checks explain any skips.
- If GitHub reports conflicts, merge `staging` into your branch, push, and wait for new passes.
- Open a `staging` → `main` pull request only when the User asks for a release. Its description holds the release Ticket's [chosen checks](scripts/release-prep/README.md#choose-checks-for-the-release-pull-request).
- When a system changes, update its page in `docs/` in the same pull request, or delete it.
- On Codex, start a sub-agent with `fork_turns="none"`. The default copies the whole conversation into the child.
