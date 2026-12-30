import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { git } from './collect.ts';

let folder: string, checkout: string, ran: string, program: string;
const own = (directory: string, ...args: string[]) =>
  execFileSync('git', ['-C', directory, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      ...{ GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com' },
      ...{ GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com' },
    },
  }).trim();
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), 'checkout-settings-')));
  const origin = join(folder, 'origin');
  checkout = join(folder, 'checkout');
  ran = join(folder, 'ran');
  program = join(folder, 'program');
  writeFileSync(program, `#!/bin/sh\necho "$0 $@" >> "${ran}"\n`, { mode: 0o755 });
  own(folder, 'init', '-q', '-b', 'main', origin);
  writeFileSync(join(origin, 'file'), 'one');
  own(origin, 'add', '-A');
  own(origin, 'commit', '-qm', 'one');
  own(origin, 'switch', '-qc', 'next');
  writeFileSync(join(origin, 'file'), 'two');
  own(origin, 'commit', '-qam', 'two');
  own(origin, 'switch', '-q', 'main');
  own(folder, 'clone', '-q', `file://${origin}`, checkout);
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));
const hook = (directory: string) =>
  writeFileSync(join(directory, '.git/hooks/post-checkout'), `#!/bin/sh\n"${program}"\n`, {
    mode: 0o755,
  });

test('git of Regular Staff reads only the settings of a checkout that it knows', async () => {
  const nested = join(checkout, 'nested');
  mkdirSync(nested);
  own(nested, 'init', '-q');
  writeFileSync(join(nested, 'file'), 'text');
  own(nested, 'add', '-A');
  own(nested, 'commit', '-qm', 'one');
  own(checkout, 'add', 'nested');
  writeFileSync(join(checkout, '.gitattributes'), '* filter=own diff=own\n');
  writeFileSync(
    join(checkout, '.gitmodules'),
    '[submodule "nested"]\n\tpath = nested\n\turl = ./nested\n\tignore = none\n\tfetchRecurseSubmodules = true\n',
  );
  own(checkout, 'add', '-A');
  own(checkout, 'commit', '-qm', 'nested');
  writeFileSync(join(nested, 'file'), 'changed');
  writeFileSync(join(checkout, 'file'), 'changed');
  for (const directory of [checkout, nested]) {
    hook(directory);
    for (const key of [
      ...['core.fsmonitor', 'core.sshCommand', 'core.askPass', 'core.gitProxy', 'core.pager'],
      ...['core.alternateRefsCommand', 'credential.helper', 'diff.external', 'gpg.program'],
      ...['filter.own.clean', 'filter.own.smudge', 'filter.own.process', 'diff.own.textconv'],
      ...['remote.origin.uploadpack', 'remote.origin.vcs', 'interactive.diffFilter'],
    ])
      own(directory, 'config', key, program);
    own(directory, 'config', 'log.showSignature', 'true');
    own(directory, 'config', 'gc.auto', '1');
  }
  // The calls go on with a setting that they do not know.
  own(checkout, 'config', 'pull.rebase', 'true');
  rmSync(ran, { force: true });

  const run = async (...args: string[]) => {
    const { returncode, stdout, stderr } = await git(checkout, args);
    expect(returncode, `${args.join(' ')}: ${stderr}`).toBe(0);
    expect(existsSync(ran), `${args.join(' ')} started a program`).toBe(false);
    return stdout.trim();
  };
  expect(await run('status', '--porcelain')).toBe('M file');
  expect(await run('diff', '--name-only', 'HEAD')).toBe('file');
  await run('ls-files', '--stage');
  await run('ls-files', '-o', '--exclude-standard');
  await run('ls-remote', '--heads', 'origin');
  await run('stash', 'list');
  await run('fetch', 'origin', 'next');
  own(checkout, 'pack-refs', '--all');
  expect(await run('worktree', 'list', '--porcelain')).toContain(`worktree ${checkout}\n`);
  expect(await run('rev-parse', '--path-format=absolute', '--git-common-dir')).toBe(
    join(checkout, '.git'),
  );
  await run('switch', '--discard-changes', '-C', 'work', 'refs/remotes/origin/next');
  expect(readFileSync(join(checkout, 'file'), 'utf8')).toBe('two');
  const linked = join(folder, 'linked');
  await run('worktree', 'add', '-b', 'linked', linked, 'main');
  await run('clean', '-ffdxq');
  // The person and the agent find everything in the checkout itself.
  const plain = ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null'];
  expect(own(checkout, ...plain, 'symbolic-ref', '--short', 'HEAD')).toBe('work');
  expect(own(checkout, 'config', 'branch.work.merge')).toBe('refs/heads/next');
  expect(own(linked, ...plain, 'symbolic-ref', '--short', 'HEAD')).toBe('linked');
  expect((await git(linked, ['switch', '-c', 'later'])).returncode).toBe(0);
  expect(existsSync(ran)).toBe(false);
});

test('git of Regular Staff starts a hook of a checkout for a switch, if its agent has full access', async () => {
  hook(checkout);
  own(checkout, 'config', 'core.fsmonitor', program);
  const as = { checkout_asks_first: false };
  expect((await git(checkout, ['status', '--porcelain'], as)).returncode).toBe(0);
  expect(existsSync(ran)).toBe(false);
  // The hooks of Git LFS need this.
  expect((await git(checkout, ['switch', '-c', 'two'], as)).returncode).toBe(0);
  expect(existsSync(ran)).toBe(true);
});
