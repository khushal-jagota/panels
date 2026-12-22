# The list of packages

This is the service at `packages.regularstaff.com`. Every Panels reads the packages of other people from it, and Publish sends a package to it. The website reads the same list. The [Managers page](../docs/managers.md#packages) says what a package is.

It is a Cloudflare Worker with one D1 database, in the Cloudflare account that also holds the website. It is separate from the website, so a publish of one never touches the other.

- `GET /packages`: the cards. `GET /packages/ID`: one whole package.
- `PUT /packages/ID`: publish, or replace with the same key. A Panels makes the ID and the key. The list keeps only a hash of the key.
- The official packages come from `server/packages/official.ts`. Only that file gives the mark.
- It accepts at most 256 KB for a package, and 10 publishes a day from one network address. It refuses a package that a home cannot read, with the same check. It accepts proposal parts and built-in layouts. It refuses custom HTML designs and commands. It does not judge the text. When a package gets a new part, deploy the list before a release of Panels that publishes it.
- It keeps the address of a sender for that count only. A daily job at 00:05 UTC deletes the addresses of earlier days. The restore history of D1 (Time Travel) can hold them for 7 days on the free plan and 30 days on the paid plan, and nobody can turn it off.

## First setup

The User decides when the list goes live.

Sign in with `npx wrangler login`. Then run these in this folder:

```sh
npx wrangler d1 create regularstaff-packages
```

Write the `database_id` that it prints in `wrangler.jsonc`. Then:

```sh
npx wrangler d1 execute regularstaff-packages --remote --file schema.sql
npx wrangler deploy
```

The deploy also makes the address and its certificate.

## Publish a change

Run `npx wrangler deploy` in this folder, from an approved revision of `staging`. Do this also when an official package changes, so that the website shows it.

## Remove a package

```sh
node package_list/remove.ts PACKAGE_ID
```

The package leaves the list for good, within about two minutes. Its Manager cannot publish it again, so a removal stays a removal. Managers that people already added stay.

## A private copy

```sh
npx wrangler d1 execute regularstaff-packages --local --file schema.sql
npx wrangler dev --port PORT
```

Start Panels with `PLAN_PACKAGE_LIST_URL=http://127.0.0.1:PORT`.
