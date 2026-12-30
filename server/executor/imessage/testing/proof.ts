// Check the signed helpers on a disposable hosted Mac without asking for access.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { lstat, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import { build_messages_helper, helperId, helperName } from '../build.ts';
import { call_helper } from '../machine.ts';

assert.equal(process.platform, 'darwin');
assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
const execute = promisify(execFile);
const run = async ([cmd, ...args]: string[]) => execute(cmd!, args, { timeout: 60000 });
const root = await mkdtemp(join(tmpdir(), 'messages-proof-'));
const trial = await mkdtemp(join(root, 'messages-trial-'));
const children = new OneShotChildren();
try {
  const test = join(root, 'outbox');
  const home = await mkdtemp(join(root, 'invented-'));
  await run([
    '/usr/bin/clang',
    fileURLToPath(new URL('./outbox.c', import.meta.url)),
    '-lsqlite3',
    '-o',
    test,
  ]);
  await run([test, home, 'prepare']);
  await run([test, home, 'cleanup']);
  console.log('The attachment check passed across two processes.');
  const normal = await build_messages_helper(root, '-', run);
  const marker = join(root, 'other-installation');
  await writeFile(marker, 'untouched', { flag: 'wx' });
  const isolated = await build_messages_helper(trial, '-', run, true);
  // The target has to run for a non-interactive Automation check.
  await run(['/usr/bin/open', '-gj', '-a', 'Messages']);
  await run([
    '/usr/bin/osacompile',
    '-o',
    join(root, 'send.scpt'),
    join(normal, 'Contents/Resources/send.applescript'),
  ]);
  const permissions = [];
  for (const [app, id, name] of [
    [normal, helperId, helperName],
    [isolated, helperId + '.trial', 'Messages Trial Helper'],
  ] as const) {
    assert.equal(app, join(app === normal ? root : trial, name + '.app'));
    await run(['/usr/bin/codesign', '--verify', '--strict', '-R', '=identifier "' + id + '"', app]);
    const { body } = await call_helper(app, children, { action: 'preflight' }, Buffer.alloc(0));
    assert.equal(body.result?.name, name);
    console.log(id, body.result);
    permissions.push(body.result);
  }
  await rm(trial, { recursive: true });
  await assert.rejects(lstat(trial), { code: 'ENOENT' });
  assert.equal(await readFile(marker, 'utf8'), 'untouched');
  await run(['/usr/bin/codesign', '--verify', '--strict', normal]);
  console.log('The trial folder is gone. The separate app still verifies.');
  // Gather both results and verify cleanup even if a runner has prior access.
  for (const result of permissions) {
    // A hosted Mac can already open the empty database. A missing database proves nothing.
    assert.ok(result.disk === 'allowed' || result.disk === 'not allowed yet');
    assert.equal(result.contacts, 'not allowed yet');
    assert.equal(result.automation, 'not allowed yet');
  }
} finally {
  children.seal();
  await children.settled();
  await rm(root, { recursive: true, force: true });
}
