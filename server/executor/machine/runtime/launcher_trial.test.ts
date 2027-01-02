import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { atomic_write_json } from '../../../environments/updates/attempts.ts';
import { move_folders, move_folders_back, rewrite_command } from './installation_move.ts';
import { mac_designated_requirement, with_newest_app_id } from './launcher_trial.ts';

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
  // An installed app takes the one under its new identifier from the same maker, and no other app.
  expect(with_newest_app_id(identity)).toBe(
    '(identifier "com.regularstaff.machine.app" or identifier "com.panels.executor.typescript.app")' +
      ' and anchor apple generic',
  );
  for (const other of [cdhash, identity.replace('executor', 'other')])
    expect(with_newest_app_id(other)).toBe(other);
  expect(() => mac_designated_requirement('TeamIdentifier=FB99BBDJBA\nCDHash=' + hash)).toThrow();
  expect(() => mac_designated_requirement('Signature=adhoc\nCDHash=invalid')).toThrow();

  const root = mkdtempSync(join(tmpdir(), 'moved-program-'));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const move = { from: join(root, 'old'), to: join(root, 'new') };
  const program = (folder: string) => join(folder, 'bin/panels');
  const mode = (path: string) => statSync(path).mode & 0o777;
  mkdirSync(join(move.from, 'bin'), { recursive: true });
  // The helper app of a joined Mac gets a new name in the same update, and so does its program.
  const app = {
    from: join(root, 'Panels TypeScript.app'),
    to: join(root, 'Regular Staff Computer.app'),
  };
  for (const [path, name] of [
    [app.from, 'Panels'],
    [app.to, 'Regular Staff Computer'],
  ] as const) {
    mkdirSync(join(path, 'Contents/MacOS'), { recursive: true });
    writeFileSync(join(path, 'Contents/MacOS', name), '#!/bin/sh\necho "$1"\n', { mode: 0o755 });
  }
  writeFileSync(
    program(move.from),
    `#!/bin/sh\nexec '${app.from}/Contents/MacOS/Panels' '${move.from}'\n`,
    { mode: 0o755 },
  );
  const before = mode(program(move.from));
  move_folders([move]);
  rewrite_command(program(move.to), [move], app, 'new');
  rmSync(app.from, { recursive: true });
  expect(execFileSync(program(move.to), { encoding: 'utf8' })).toBe(move.to + '\n');
  expect(mode(program(move.to))).toBe(before);
  renameSync(app.to, app.from);
  renameSync(
    join(app.from, 'Contents/MacOS/Regular Staff Computer'),
    join(app.from, 'Contents/MacOS/Panels'),
  );
  rewrite_command(program(move.to), [move], app, 'back');
  move_folders_back([move]);
  expect(execFileSync(program(move.from), { encoding: 'utf8' })).toBe(move.from + '\n');
  expect(mode(program(move.from))).toBe(before);
  // A record can hold a key, so it does not keep a mode that lets others read it.
  const record = join(root, 'record.json');
  writeFileSync(record, '{}', { mode: 0o644 });
  atomic_write_json(record, {});
  expect(mode(record)).toBe(0o600);
});
