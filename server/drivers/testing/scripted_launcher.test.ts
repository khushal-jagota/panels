import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { scripted_launcher } from './scripted_launcher.ts';

test('a stand-in uses the selected Node and script when both paths contain spaces and apostrophes', async () => {
  const root = await mkdtemp(join(tmpdir(), "Mac's Application Support "));
  try {
    const node = join(root, 'node');
    const script = join(root, 'probe.mjs');
    const launcher = join(root, 'stand-in');
    await symlink(process.execPath, node);
    await writeFile(
      script,
      'console.log(JSON.stringify([process.argv0, process.env.UNIT18_TRACE, process.env.HOME, ...process.argv.slice(2)]))',
    );
    await writeFile(launcher, scripted_launcher(node, script, { UNIT18_TRACE: root }), {
      mode: 0o755,
    });
    const args = ['--version', "a b's", '', '*'];
    const output = execFileSync(launcher, args, {
      env: { HOME: root, PATH: '' },
      encoding: 'utf8',
    });
    expect(JSON.parse(output)).toEqual([node, root, root, ...args]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
