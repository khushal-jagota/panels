import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { atomic_write_json } from '../../../environments/updates/attempts.ts';
import { backwards, move_folders, move_folders_back, rewrite_file } from './installation_move.ts';
import { mac_designated_requirement } from './launcher_trial.ts';

test('an update keeps the signing requirement of a Mac app, and a program that moves still runs', () => {
  const hash = 'a'.repeat(40),
    cdhash = 'cdhash H"' + hash + '"';
  const identity = 'identifier "com.panels.executor.typescript.app" and anchor apple generic';
  expect(mac_designated_requirement('Executable=/a\ndesignated => ' + identity)).toBe(identity);
  expect(mac_designated_requirement('Executable=/a\n# designated => ' + cdhash)).toBe(cdhash);
  expect(
    mac_designated_requirement('# designated => ' + cdhash + '\ndesignated => ' + identity),
  ).toBe(identity);
  expect(mac_designated_requirement('Signature=adhoc\nCDHash=' + hash)).toBe(cdhash);
  expect(() => mac_designated_requirement('TeamIdentifier=FB99BBDJBA\nCDHash=' + hash)).toThrow();
  expect(() => mac_designated_requirement('Signature=adhoc\nCDHash=invalid')).toThrow();

  const root = mkdtempSync(join(tmpdir(), 'moved-program-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const move = { from: join(root, 'old'), to: join(root, 'new') };
  const program = (folder: string) => join(folder, 'bin/panels');
  const mode = (path: string) => statSync(path).mode & 0o777;
  mkdirSync(join(move.from, 'bin'), { recursive: true });
  writeFileSync(program(move.from), `#!/bin/sh\necho ${move.from}\n`, { mode: 0o755 });
  const before = mode(program(move.from));
  move_folders([move]);
  rewrite_file(program(move.to), [move]);
  expect(execFileSync(program(move.to), { encoding: 'utf8' })).toBe(move.to + '\n');
  expect(mode(program(move.to))).toBe(before);
  rewrite_file(program(move.to), backwards([move]));
  move_folders_back([move]);
  expect(execFileSync(program(move.from), { encoding: 'utf8' })).toBe(move.from + '\n');
  expect(mode(program(move.from))).toBe(before);
  // A record can hold a key, so it does not keep a mode that lets others read it.
  const record = join(root, 'record.json');
  writeFileSync(record, '{}', { mode: 0o644 });
  atomic_write_json(record, {});
  expect(mode(record)).toBe(0o600);
});
