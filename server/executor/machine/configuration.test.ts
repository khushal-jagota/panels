import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { executor_paths } from './configuration.ts';
import { mac_installation_paths, python_executor_root } from './platform.ts';

const roots: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});
test('physical Python-root aliases refuse through absent tails without folding distinct paths', () => {
  const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'mac-root-alias-')));
  roots.push(home);
  const current = mac_installation_paths(home);
  expect(current.state).toBe(join(home, 'Library/Application Support/RegularStaffMachine'));
  expect(current.job).toBe('com.regularstaff.machine');
  const previous = join(home, 'Library/Application Support/Panels/executor-typescript');
  expect(mac_installation_paths(home, previous)).toMatchObject({
    state: previous,
    job: 'com.panels.executor.typescript',
  });
  // An update gives the job its newest name, and the data folder can still have the earlier one.
  const jobs = join(home, 'Library/LaunchAgents');
  fs.mkdirSync(jobs, { recursive: true });
  fs.writeFileSync(join(jobs, 'com.regularstaff.machine.plist'), '');
  expect(mac_installation_paths(home, previous)).toMatchObject({
    state: previous,
    job: 'com.regularstaff.machine',
    plist: join(jobs, 'com.regularstaff.machine.plist'),
  });
  const legacy = python_executor_root(home),
    alias = join(dirname(legacy), 'EXECUTOR');
  fs.mkdirSync(legacy, { recursive: true });
  fs.mkdirSync(alias, { recursive: true });
  const native_stat = fs.statSync,
    identity = native_stat(legacy, { bigint: true });
  if (native_stat(alias, { bigint: true }).ino !== identity.ino)
    expect(executor_paths({ HOME: home, REGULAR_STAFF_EXECUTOR_ROOT: alias }).root).toBe(alias);
  const observed: string[] = [];
  const lookup = vi
    .spyOn(fs, 'statSync')
    .mockImplementation((...args: Parameters<typeof fs.statSync>) => {
      observed.push(String(args[0]));
      return args[0] === alias ? identity : Reflect.apply(native_stat, fs, args);
    });
  const refusal = 'TypeScript executor root must be separate from the Python executor root';
  expect(() => executor_paths({ HOME: home, REGULAR_STAFF_EXECUTOR_ROOT: alias })).toThrow(refusal);
  const missing = join(alias, 'not-created', 'spool');
  expect(() => executor_paths({ HOME: home, REGULAR_STAFF_EXECUTOR_ROOT: missing })).toThrow(
    refusal,
  );
  expect(observed).toContain(missing);
  expect(observed).toContain(alias);
  const denied = Object.assign(new Error('metadata denied'), { code: 'EACCES' });
  lookup.mockImplementation(() => {
    throw denied;
  });
  expect(() => executor_paths({ HOME: home, REGULAR_STAFF_EXECUTOR_ROOT: alias })).toThrow(denied);
});

test.skipIf(process.platform !== 'linux')(
  'Linux uses the join data root and refuses relative XDG paths',
  () => {
    const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'linux-root-')));
    roots.push(home);
    const fallback = join(home, '.local/share/regular-staff-machine/data');
    expect(executor_paths({ HOME: home }).root).toBe(fallback);
    expect(executor_paths({ HOME: home, XDG_DATA_HOME: '' }).root).toBe(fallback);
    const xdg = join(home, 'data');
    expect(executor_paths({ HOME: home, XDG_DATA_HOME: xdg }).root).toBe(
      join(xdg, 'regular-staff-machine/data'),
    );
    const previous = join(home, '.local/share/panels/executor-typescript/data');
    fs.mkdirSync(previous, { recursive: true });
    fs.writeFileSync(join(previous, 'machine-credential.json'), '{}');
    expect(executor_paths({ HOME: home }).root).toBe(previous);
    const explicit = join(home, 'private-executor');
    expect(
      executor_paths({ HOME: home, XDG_DATA_HOME: xdg, REGULAR_STAFF_EXECUTOR_ROOT: explicit })
        .root,
    ).toBe(explicit);
    expect(() => executor_paths({ HOME: home, XDG_DATA_HOME: 'relative' })).toThrow('absolute');
    expect(() =>
      executor_paths({
        HOME: home,
        XDG_DATA_HOME: 'relative',
        REGULAR_STAFF_EXECUTOR_ROOT: explicit,
      }),
    ).toThrow('absolute');
  },
);
