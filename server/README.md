# Regular Staff server

This package is the Regular Staff backend. The home server and the machine code on every joined machine run it. `main.ts` starts it, `core/start.ts` composes it, `areas.ts` lists the areas, and [`cli/`](cli/README.md) holds the CLI.

From the repository root:

```sh
scripts/dev npm --prefix server ci
scripts/dev npm --prefix server run check
scripts/dev npm --prefix server run test
```

Format only the files that you changed:

```sh
server/node_modules/.bin/prettier --write server/<file>.ts
```

Never run `npm run format` or give Prettier a folder. It rewrites JSON fixtures that tests check by hash.

To try the server, start `server/test_host.ts` with `PLAN_TEST_MODE=1` and isolated `PLAN_*` settings. The database must exist and be inside the OS temp folder or a registered test root.

The [iOS compatibility procedure](../ops/ios/compatibility.md) covers the review that a release needs.
