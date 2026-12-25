import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { git } from './collect.ts';

test('git of Regular Staff starts a hook of a checkout only for a switch, and not if its agent asks first', async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'checkout-programs-')));
  const ran = join(folder, 'ran');
  const checkout = join(folder, 'checkout');
  const own = (...args: string[]) => execFileSync('git', ['-C', checkout, ...args]);
  try {
    execFileSync('git', ['init', '-q', checkout]);
    writeFileSync(join(checkout, 'file'), 'text');
    own('add', '-A');
    own('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'one');
    const program = join(folder, 'program');
    writeFileSync(program, `#!/bin/sh\necho ran >> "${ran}"\n`, { mode: 0o755 });
    writeFileSync(join(checkout, '.git/hooks/post-checkout'), `#!/bin/sh\n"${program}"\n`, {
      mode: 0o755,
    });
    own('config', 'core.fsmonitor', program);
    expect((await git(checkout, ['status', '--porcelain'])).returncode).toBe(0);
    const next = (name: string, checkout_asks_first: boolean) =>
      git(checkout, ['switch', '-c', name], { checkout_asks_first });
    expect((await next('one', true)).returncode).toBe(0);
    expect(existsSync(ran)).toBe(false);
    // The hooks of Git LFS need this.
    expect((await next('two', false)).returncode).toBe(0);
    expect(existsSync(ran)).toBe(true);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
