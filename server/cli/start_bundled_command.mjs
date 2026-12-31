// bin/panels of a release starts most commands here, with the digest of the bundle it was built
// with. A missing, damaged or other bundle must never stop a command, so the source runs then.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const { app_sha } = JSON.parse(readFileSync(new URL('../../manifest.json', import.meta.url)));
if (!/^[0-9a-f]{40}$/.test(app_sha)) throw Error('Invalid application revision');
process.env.REGULAR_STAFF_APP_SHA = app_sha;
const [digest] = process.argv.splice(2, 1);
const bundle = new URL('./bundled_command.mjs', import.meta.url);
let command;
try {
  if (createHash('sha256').update(readFileSync(bundle)).digest('hex') === digest)
    command = await import(bundle.href);
} catch {}
command ??= await import('./main.ts');
await command.main();
