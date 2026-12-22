import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { runtime_of_command } from '../../executor/machine/runtime/keep_previous_agents.ts';
import { first_machine_arguments } from '../../installation/machine.ts';
import { LINUX_EXECUTOR_ENTRYPOINT } from '../../environments/linux_executor/configuration.ts';
import { linux_executor_path } from '../../environments/linux_executor/logic/paths.ts';
import { backend_executable_path } from './environment.ts';
import { keep_release_agents } from './keep_release_copy.ts';
import { RecordingBackendProbeEnvironment } from './recording_environment.ts';

const disk = vi.hoisted(() => ({ links: true, free: Number.MAX_SAFE_INTEGER }));
vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof import('node:fs/promises')>();
  return {
    ...actual,
    link: (...paths: Parameters<typeof actual.link>) =>
      disk.links
        ? actual.link(...paths)
        : Promise.reject(Object.assign(new Error('another disk'), { code: 'EXDEV' })),
    statfs: async () => ({ bavail: disk.free, bsize: 1 }),
  };
});
const homes: string[] = [];
afterEach(() => {
  Object.assign(disk, { links: true, free: Number.MAX_SAFE_INTEGER });
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** A machine that runs Codex from its release. As Codex does, the program is in a second package. */
function machine() {
  const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'kept-agent-')));
  homes.push(home);
  const release = join(home, 'releases/old');
  const modules = join(release, 'agent_backends/node_modules');
  const put = (path: string, text: string, mode = 0o644) => {
    fs.mkdirSync(join(path, '..'), { recursive: true });
    fs.writeFileSync(path, text, { mode });
  };
  put(
    join(modules, '@openai/codex/package.json'),
    '{"optionalDependencies":{"@openai/codex-here":"1","@openai/codex-elsewhere":"1"}}',
  );
  const script = (body: string) => `#!/bin/sh\ncd "$(dirname "$(readlink -f "$0")")"\n${body}\n`;
  put(join(modules, '@openai/codex/bin/codex.js'), script('. ../../codex-here/program'), 0o755);
  put(join(modules, '@openai/codex-here/package.json'), '{}');
  put(join(modules, '@openai/codex-here/program'), 'echo codex-cli 1.2.3');
  put(join(modules, 'unrelated/package.json'), '{}');
  fs.mkdirSync(join(modules, '.bin'));
  fs.symlinkSync('../@openai/codex/bin/codex.js', join(modules, '.bin/codex'));
  const node = join(home, 'node/bin/node');
  const environment = (runtime: string) => ({
    HOME: home,
    PATH: linux_executor_path(runtime, node, home),
  });
  const commands = new RecordingBackendProbeEnvironment();
  commands.user_local_npm_prefix = () => join(home, '.local');
  commands.real_path = fs.realpathSync;
  commands.run = async ([program, ...rest]) => {
    const ran = spawnSync(program!, rest, { encoding: 'utf8' });
    return { exit_code: ran.status ?? -1, standard_output: ran.stdout, standard_error: '' };
  };
  const root = join(home, '.local/share/panels/backends/codex');
  return {
    home,
    modules,
    put,
    commands,
    root,
    copies: () => (fs.existsSync(root) ? fs.readdirSync(root) : []),
    before: () => backend_executable_path('codex', environment(release)),
    after: () => backend_executable_path('codex', environment(join(home, 'releases/new'))),
    keep: () =>
      keep_release_agents({
        previous_environment: environment(release),
        commands,
        signal: new AbortController().signal,
      }),
  };
}
const version = (path: string | null) =>
  spawnSync(path!, ['--version'], { encoding: 'utf8' }).stdout.trim();

test('the agent of a release stays in use after a release without agents, also when files are copied', async () => {
  for (const links of [true, false]) {
    const { modules, put, home, root, keep, before, after, copies } = machine();
    disk.links = links;
    expect(before()).toBe(join(modules, '.bin/codex'));
    expect(after()).toBeNull();
    // The person's copy in a tool folder was not in use before. The update does not switch to it.
    put(join(home, '.volta/bin/codex'), '#!/bin/sh\necho codex-cli 0.0.1\n', 0o755);
    await keep();
    const kept = after();
    expect(version(kept)).toBe('codex-cli 1.2.3');
    const program = 'node_modules/@openai/codex-here/program';
    const inode = (folder: string) => fs.statSync(join(folder, program)).ino;
    expect(inode(join(root, 'current/lib')) === inode(join(modules, '..'))).toBe(links);
    expect(fs.readdirSync(join(root, 'current/lib/node_modules'))).toEqual(['@openai']);
    // The old release is as it was, and a second run of the step adds nothing.
    expect(version(join(modules, '.bin/codex'))).toBe('codex-cli 1.2.3');
    const found = copies();
    await keep();
    expect(copies()).toEqual(found);
    fs.rmSync(modules, { recursive: true });
    expect(version(after())).toBe('codex-cli 1.2.3');
  }
});

test('the copy of the person stays as it is, and a link that leads nowhere is named', async () => {
  const own = machine();
  own.put(join(own.home, '.local/bin/codex'), '#!/bin/sh\necho codex-cli 9.0.0\n', 0o755);
  await own.keep();
  expect(own.copies()).toEqual([]);
  expect(version(own.after())).toBe('codex-cli 9.0.0');

  const broken = machine();
  const link = join(broken.home, '.local/bin/codex');
  fs.mkdirSync(join(link, '..'), { recursive: true });
  fs.symlinkSync('/nonexistent/codex', link);
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await broken.keep();
  expect(warned.mock.calls.flat().join()).toContain(link);
  expect(fs.readlinkSync(link)).toBe('/nonexistent/codex');
  expect(version(broken.after())).toBe('codex-cli 1.2.3');
});

test('an agent that cannot be kept stops the update, unless it did not start before either', async () => {
  const full = machine();
  Object.assign(disk, { links: false, free: 1024 });
  await expect(full.keep()).rejects.toThrow('The disk of this machine is full.');
  expect(full.copies()).toEqual([]);
  expect(version(full.before())).toBe('codex-cli 1.2.3');
  Object.assign(disk, { links: true });

  const slow = machine();
  slow.commands.run = async () => ({ exit_code: -1, standard_output: '', standard_error: '' });
  await expect(slow.keep()).rejects.toThrow('the previous version continues');
  expect(slow.copies()).toEqual([]);

  const dead = machine();
  dead.put(join(dead.modules, '@openai/codex-here/program'), 'exit 1');
  const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await dead.keep();
  expect(warned.mock.calls.flat().join()).toContain('does not start, so it is not kept');
  expect(dead.copies()).toEqual([]);
});

test('the release that an update replaces is found for a joined machine and for the machine of a home', () => {
  const home = { root: '/home/me/panels', revision: 'a'.repeat(40) };
  expect(runtime_of_command(first_machine_arguments(home as never, {} as never).slice(4))).toBe(
    '/home/me/panels/machine/runtime',
  );
  expect(runtime_of_command(['/bin/node', `/r/old/${LINUX_EXECUTOR_ENTRYPOINT}`, 'executor'])).toBe(
    '/r/old',
  );
});
