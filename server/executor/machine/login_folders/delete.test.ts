import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { OneShotChildren } from '../../../lifecycle/owned_processes.ts';
import { delete_login_folder, login_folders_on_disk } from './delete.ts';

const git = { children: new OneShotChildren(), environment: {} };

// Risk: the delete of an added account reaches the login of the person, another account, or a file
// outside the folder.
test('a login folder goes alone, whatever its name, its path or its contents are', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'login-delete-')));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  let homes = 0;
  /** The logins of "claude" in a new executor root, beside files that belong to the person. */
  const home = () => {
    const base = join(root, `home-${homes++}`);
    const executor = join(base, 'executor');
    const person = join(base, '.claude');
    const logins = join(executor, 'agent-accounts/claude');
    for (const folder of [person, join(logins, 'acc_work/inside'), join(logins, 'acc_team')]) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, 'login'), 'invented');
    }
    const remove = (account_id = 'acc_work', program = 'claude', sessions: string[] = []) =>
      delete_login_folder(executor, { program, account_id }, sessions, git);
    const others_stay = () => {
      expect(readFileSync(join(person, 'login'), 'utf8')).toBe('invented');
      expect(readFileSync(join(logins, 'acc_team/login'), 'utf8')).toBe('invented');
    };
    return { base, executor, person, logins, work: join(logins, 'acc_work'), remove, others_stay };
  };

  // No ID can name the first account, a folder above, or a path.
  const ids = home();
  mkdirSync(join(ids.logins, 'claude'));
  for (const id of [
    '',
    '.',
    '..',
    '../..',
    'claude',
    'acc_work/inside',
    '/',
    'a'.repeat(65),
    'a\0',
  ])
    await expect(ids.remove(id), id).rejects.toThrow('This is not an added account.');
  for (const program of ['', '..', '../agent-accounts/claude'])
    await expect(ids.remove('acc_work', program)).rejects.toThrow('This is not an added account.');
  await ids.remove('acc_unknown');
  expect(existsSync(join(ids.work, 'inside/login'))).toBe(true);
  ids.others_stay();

  // The machine asks about real names only, also for a program that it does not know.
  mkdirSync(join(ids.executor, 'agent-accounts/later_program/acc_new'), { recursive: true });
  mkdirSync(join(ids.logins, '.hidden'));
  writeFileSync(join(ids.executor, 'agent-accounts/a-file'), '');
  expect(
    login_folders_on_disk(ids.executor)
      .map(({ program, account_id }) => `${program}/${account_id}`)
      .sort(),
  ).toEqual(['claude/acc_team', 'claude/acc_work', 'later_program/acc_new']);

  // A link at each step below the executor root stops the delete.
  for (const step of [
    'agent-accounts',
    'agent-accounts/claude',
    'agent-accounts/claude/acc_work',
  ]) {
    const linked = home();
    const real = join(linked.base, 'moved');
    renameSync(join(linked.executor, step), real);
    symlinkSync(real, join(linked.executor, step));
    await expect(linked.remove(), step).rejects.toThrow('is not a folder');
    expect(existsSync(join(real, step.endsWith('work') ? 'inside' : '')), step).toBe(true);
    linked.others_stay();
  }
  const to_person = home();
  rmSync(to_person.work, { recursive: true });
  symlinkSync(to_person.person, to_person.work);
  await expect(to_person.remove()).rejects.toThrow('is not a folder');
  to_person.others_stay();

  // A link to the executor root itself is the choice of the person.
  const moved_root = home();
  symlinkSync(moved_root.executor, join(moved_root.base, 'link'));
  await delete_login_folder(
    join(moved_root.base, 'link'),
    { program: 'claude', account_id: 'acc_work' },
    [],
    git,
  );
  expect(existsSync(moved_root.work)).toBe(false);
  moved_root.others_stay();

  // Links inside go without their targets, and a folder without write access goes too.
  const inside = home();
  symlinkSync(inside.person, join(inside.work, 'person'));
  symlinkSync(join(inside.person, 'login'), join(inside.work, 'inside/file'));
  chmodSync(join(inside.work, 'inside'), 0o500);
  chmodSync(inside.work, 0o500);
  await inside.remove();
  expect(existsSync(inside.work)).toBe(false);
  inside.others_stay();

  // Recorded usage moves out first. A second copy gets a place of its own.
  const usage = home();
  const sessions = join(usage.work, 'projects');
  for (const text of ['first', 'second']) {
    mkdirSync(sessions, { recursive: true });
    writeFileSync(join(sessions, 'session'), text);
    await usage.remove('acc_work', 'claude', [sessions, join(usage.work, 'never-made')]);
    expect(existsSync(usage.work)).toBe(false);
  }
  const kept = join(usage.executor, 'removed-agent-accounts/claude');
  expect(readFileSync(join(kept, 'acc_work/projects/session'), 'utf8')).toBe('first');
  expect(readFileSync(join(kept, 'acc_work.2/projects/session'), 'utf8')).toBe('second');
  // Only a folder inside the login can move.
  mkdirSync(usage.work);
  for (const outside of [usage.person, usage.work, join(usage.work, '../acc_team')])
    await expect(usage.remove('acc_work', 'claude', [outside])).rejects.toThrow('is not inside');
  usage.others_stay();
});
