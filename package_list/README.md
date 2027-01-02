# The list of ready Managers

This is the service at `packages.regularstaff.com`. A connected home reads the list of ready Managers. Publish sends a Manager’s draft to the list. The website reads the same list. The [Managers page](../docs/managers.md#packages) says what a ready Manager is.

It is a Cloudflare Worker with one D1 database, in the Cloudflare account that also holds the website. It is separate from the website, so a publish of one never touches the other.

- `GET /packages`: the cards. `GET /packages/ID`: one complete ready Manager.
- `PUT /packages/ID`: publish, or replace with the same key. A Panels makes the ID and the key. The list keeps only a hash of the key.
- The official ready Managers come from `server/packages/official.ts`. Only that file gives the mark.
- It accepts at most 256 KB for a ready Manager, and 10 publishes a day from one network address. It refuses a ready Manager that a home cannot read, with the same check. It accepts proposal parts and built-in layouts. It refuses custom HTML designs and commands. It does not judge the text. When a ready Manager gets a new part, deploy the list before a release of Panels that publishes it.
- It keeps the address of a sender for that count only. A daily job at 00:05 UTC deletes the addresses of earlier days. The restore history of D1 (Time Travel) can hold them for 7 days on the free plan and 30 days on the paid plan, and nobody can turn it off.

## First setup

The public list is the default outside test mode. Set `REGULAR_STAFF_PACKAGE_LIST_URL` to use a private copy or set it to an empty string to disable the list and Publish.

Use the newest green `staging`. Run the private check below before going live. Wait for the User to approve launch with the website. Run these commands in `package_list/` on VPS 1.

1. Sign in when the User is ready. Keep the existing Pages scopes. [Custom domains](https://developers.cloudflare.com/workers/authorization/workers/) need Workers Scripts and Workers Routes write access. Wrangler 4.176.2 offers both, D1 write and Zone read.

```sh
npx wrangler login --device --scopes account:read user:read pages:write zone:read d1:write workers_scripts:write workers_routes:write
```

Give the User the complete Cloudflare link on the “Opening a link” line. It includes the approval code. The User selects Allow in the browser. Wrangler polls Cloudflare on VPS 1 for the answer. No port forwarding is needed. Keep the link private.

2. Check that the Pages project includes `regularstaff.com`. Stop if either name exists. For the last command, continue only if Cloudflare explicitly says the Worker does not exist. An access error proves nothing.

```sh
npx wrangler pages project list
npx wrangler d1 list
npx wrangler deployments list --name regularstaff-packages --json >/dev/null
```

3. Run `npx wrangler d1 create regularstaff-packages`. Replace only `SET_AT_FIRST_SETUP` in `wrangler.jsonc` with the returned database ID. Merge that change through a pull request to `staging` after the three required checks pass. From that revision, run:

```sh
npx wrangler d1 execute regularstaff-packages --remote --file schema.sql
npx wrangler deploy
```

If Wrangler asks to replace an existing record, stop. The deploy creates the address, certificate and daily cleanup.

4. Run the check below. Start a private home with `REGULAR_STAFF_PACKAGE_LIST_URL=https://packages.regularstaff.com`. Open Settings → Managers to hire and check that the list has no error.

## Check the list

This publishes one temporary listing. For a private copy, replace the address on the first line with `http://127.0.0.1:PORT`. Run from `package_list/`. The check removes the listing even if a later step fails. It keeps the publishing key in memory.

```sh
REGULAR_STAFF_PACKAGE_LIST_URL=https://packages.regularstaff.com node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
const base = process.env.REGULAR_STAFF_PACKAGE_LIST_URL
const list = base + '/packages'
const id = randomBytes(12).toString('hex')
const url = list + '/' + id
const headers = { authorization: 'Bearer ' + randomBytes(32).toString('hex') }
const put = body => fetch(url, { method: 'PUT', headers, body })
const checkList = async () => {
  const { packages } = await (await fetch(list)).json()
  assert.deepEqual(packages.map(p => [p.id, p.official]), [['coding', true]])
}
await checkList()
const item = { title: 'Paper shapes', line: 'Fold paper.',
  how_it_works: 'Fold a sheet.', responsible_for: 'Folds.', instructions: [],
  questions: [], ticket_types: [], avatar: { character: 'orbit', eyes: 'joy' }, colour: 'colour-14' }
assert.equal((await put(JSON.stringify(item))).status, 200)
try {
  assert.deepEqual((await (await fetch(url)).json()).package, item)
  item.line = 'Fold a boat.'
  assert.equal((await put(JSON.stringify(item))).status, 200)
  assert.deepEqual((await (await fetch(url)).json()).package, item)
  assert.equal((await put('x'.repeat(262145))).status, 413)
} finally {
  const target = new URL(base).hostname === '127.0.0.1' ? '--local' : '--remote'
  execFileSync('node', ['remove.ts', id, target], { stdio: 'inherit' })
}
await checkList()
JS
```

## Publish a change

Run `npx wrangler deploy` in this folder, from an approved revision of `staging`. Do this also when an official ready Manager changes, so that the website shows it.

## Remove a ready Manager from the list

```sh
node package_list/remove.ts READY_ID
```

The listing leaves the list for good, within about two minutes. Its author cannot publish it again, so a removal stays a removal. Managers that people already added stay.

## A private copy

```sh
npx wrangler d1 execute regularstaff-packages --local --file schema.sql
npx wrangler dev --port PORT
```

Start Panels with `REGULAR_STAFF_PACKAGE_LIST_URL=http://127.0.0.1:PORT`.

## Connections and scripts

The list accepts two optional parts. Each connection names a job, its purpose,
whether it is optional and the catalog services that can do it. Each script
includes its full source, description, schedule and the services it can read
for each job. The list checks every offered choice before it saves a copy.
It never runs code. The 256 KB total includes the code. Each script must fit
the existing 64 KB schedule limit. Account choices and time zones belong to
the hiring home.

Deploy this reader before a release that publishes these parts. Older homes
reject the unfamiliar parts and keep the original listing intact.
