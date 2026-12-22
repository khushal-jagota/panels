import { BackendLaunchGuard } from '../../executor/machine/runner/backend_launch_guard.ts';
import { install_bundled } from './bundled.ts';
import { RecordingBackendProbeEnvironment } from './recording_environment.ts';
import {
  existsSync,
  rmSync,
  readFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { backend_executable_path } from './environment.ts';

function account() {
  const home = mkdtempSync(join(tmpdir(), 'cli-home-'));
  const install = (folder: string, name = 'claude') => {
    mkdirSync(join(home, folder), { recursive: true });
    const path = join(home, folder, name);
    writeFileSync(path, '#!/bin/sh\n');
    chmodSync(path, 0o755);
    return path;
  };
  return {
    home,
    install,
    find: () => backend_executable_path('claude', { HOME: home, PATH: '/nonexistent' }),
  };
}

test('finds a CLI that a version manager installed, preferring the newest nvm version', () => {
  const { install, find } = account();
  install('.nvm/versions/node/v20.9.0/bin');
  const newest = install('.nvm/versions/node/v22.11.0/bin');
  install('.nvm/versions/node/v9.0.0/bin');
  expect(find()).toBe(newest);
});

test('finds fnm, volta, bun and a prefix named in .npmrc', () => {
  const fnm = account();
  expect(fnm.install('.local/share/fnm/node-versions/v22.1.0/installation/bin')).toBe(fnm.find());
  const volta = account();
  expect(volta.install('.volta/bin')).toBe(volta.find());
  const bun = account();
  expect(bun.install('.bun/bin')).toBe(bun.find());
  const relative = account();
  writeFileSync(join(relative.home, '.npmrc'), 'prefix=tools\n');
  relative.install('tools/bin');
  expect(relative.find()).toBeNull();
  const custom = account();
  writeFileSync(join(custom.home, '.npmrc'), `prefix=${join(custom.home, 'tools')}\n`);
  expect(custom.install('tools/bin')).toBe(custom.find());
});

test('PATH wins over the folder scan and only a verified upgrade replaces a bundled tool', async () => {
  const { home, install, find } = account();
  expect(find()).toBeNull();
  install('.volta/bin');
  const on_path = install('bin');
  expect(backend_executable_path('claude', { HOME: home, PATH: join(home, 'bin') })).toBe(on_path);
  // Failed upgrades must preserve the active copy. Explicit account installs still win.
  const bin = 'agent_backends/node_modules/.bin';
  const original = install(bin);
  const executable = () =>
    backend_executable_path('claude', { HOME: home, PATH: join(home, bin) })!;
  const environment = new RecordingBackendProbeEnvironment();
  environment.user_local_npm_prefix = () => join(home, '.local');
  let version = '1.0.0';
  environment.run = async (args) => {
    if (args[0] === 'npm') {
      const prefix = args[args.indexOf('--prefix') + 1]!;
      mkdirSync(join(prefix, 'bin'), { recursive: true });
      writeFileSync(join(prefix, 'bin', 'claude'), version, { mode: 0o755 });
    }
    return { exit_code: 0, standard_output: version, standard_error: '' };
  };
  const publish = () =>
    install_bundled(
      environment,
      'claude',
      'test-tool',
      { executable_path: executable(), version: readFileSync(executable(), 'utf8') },
      { timeout_seconds: 1 },
    );
  try {
    expect(executable()).toBe(original);
    expect((await publish()).exit_code).toBe(0);
    const active = executable();
    expect(active).not.toBe(original);
    expect((await publish()).exit_code).toBe(0);
    expect(executable()).toBe(active);
    const anotherPrefix = 'node/lib/node_modules/@anthropic-ai/claude-code/bin';
    const external = install(anotherPrefix);
    expect(backend_executable_path('claude', { HOME: home, PATH: join(home, anotherPrefix) })).toBe(
      external,
    );
    version = 'unreadable';
    expect((await publish()).exit_code).not.toBe(0);
    expect(executable()).toBe(active);
    const guard = new BackendLaunchGuard();
    const launch = await guard.begin_launch('claude', new AbortController().signal);
    launch.select(active);
    const close = launch.child();
    launch();
    version = '2.0.0';
    expect((await publish()).exit_code).toBe(0);
    expect(readFileSync(executable(), 'utf8')).toBe('2.0.0');
    expect(backend_executable_path('claude', { HOME: home, PATH: join(home, 'bin') })).toBe(
      on_path,
    );
    const second = executable();
    version = '3.0.0';
    expect((await publish()).exit_code).toBe(0);
    expect(existsSync(second)).toBe(false);
    expect(readFileSync(active, 'utf8')).toBe('1.0.0');
    close();
    await vi.waitFor(() => expect(existsSync(active)).toBe(false));
    expect(readFileSync(executable(), 'utf8')).toBe('3.0.0');
    expect(readFileSync(original, 'utf8')).toBe('#!/bin/sh\n');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
