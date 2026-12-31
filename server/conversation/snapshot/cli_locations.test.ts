import type { ArchiveAccountInstall } from '../../drivers/core/account_install.ts';
import { built_in_driver_of } from '../../drivers/built_in_manifests.ts';
import { local_action } from './contracts.ts';
import { update_advisory, updates_beside_active_files } from './advisory.ts';
import { executor_link_socket_path } from '../../core/http/executor_link.ts';
import { BackendLaunchGuard } from '../../executor/machine/runner/backend_launch_guard.ts';
import {
  move_agent_programs,
  move_agent_programs_back,
  moves_agent_programs,
} from './account_folder.ts';
import { prune_releases, retain_release } from './releases.ts';
import { install_bundled, person_program } from './bundled.ts';
import { RecordingBackendProbeEnvironment } from './recording_environment.ts';
import {
  existsSync,
  realpathSync,
  symlinkSync,
  rmSync,
  readFileSync,
  readdirSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { create } from 'tar';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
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

test('finds nvm (the newest version), fnm, volta, bun and a custom npm prefix and selects the updater for the resolved target', async () => {
  const nvm = account();
  nvm.install('.nvm/versions/node/v20.9.0/bin');
  const newest = nvm.install('.nvm/versions/node/v22.11.0/bin');
  nvm.install('.nvm/versions/node/v9.0.0/bin');
  expect(nvm.find()).toBe(newest);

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
  const prefix = join(custom.home, 'Node tools');
  writeFileSync(join(custom.home, '.npmrc'), `prefix=${prefix}\n`);
  const executable = custom.install('Node tools/bin');
  expect(custom.find()).toBe(executable);

  // The same launcher can point at a native tool or an npm package. Only one
  // of these updaters can run while a Worker uses the installation.
  const environment = new RecordingBackendProbeEnvironment();
  environment.user_local_npm_prefix = () => join(custom.home, '.local');
  const recipe = built_in_driver_of('claude')!.manifest.status_recipe;
  const read = async (target: string) => {
    environment.real_paths.set(executable, target);
    return (await update_advisory(recipe, executable, '1.0.0', environment))!;
  };
  const native = await read(join(custom.home, '.local/share/claude/versions/1.0.0'));
  expect(native.update_command).toEqual([executable, 'update']);
  expect(updates_beside_active_files(native)).toBe(true);
  const npm = prefix + '/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe';
  expect((await read(npm)).update_command).toBeNull();
  environment.writable_prefixes.add(prefix);
  const managed = await read(npm);
  expect(managed.update_command).toEqual([
    'npm',
    'install',
    '--global',
    '--prefix',
    prefix,
    '@anthropic-ai/claude-code@latest',
  ]);
  expect(updates_beside_active_files(managed)).toBe(false);
  expect((await read(prefix + '/lib/node_modules/unrelated/bin/claude')).update_command).toBeNull();
  expect(
    (await read('/project/node_modules/@anthropic-ai/claude-code/bin/claude.exe')).update_command,
  ).toBeNull();
  expect(environment.registry_lookups).toEqual(['@anthropic-ai/claude-code']);
  // A copy of ours keeps the package it came from. OpenCode 1 does not become OpenCode 2.
  const opencode = built_in_driver_of('opencode')!.manifest;
  const copy = join(
    custom.home,
    '.local/share/regular-staff-agents/backends/opencode/release-aaaaaa',
  );
  Object.assign(environment, { install_bundled: () => {} });
  for (const name of ['opencode-ai', '@opencode/cli']) {
    environment.real_paths.set(
      join(copy, 'bin/opencode'),
      join(copy, 'lib/node_modules', name, 'bin/opencode'),
    );
    const advisory = await update_advisory(
      opencode.status_recipe,
      join(copy, 'bin/opencode'),
      '1.0.0',
      environment,
      opencode.account_install,
    );
    expect(advisory![local_action]).toMatchObject({ source: { package: name } });
  }
  // The older package of Pi has ended, so our own copy of it moves on.
  const pi = built_in_driver_of('pi_coding_agent')!.manifest;
  const pi_copy = join(custom.home, '.local/share/regular-staff-agents/backends/pi/release-aaaaaa');
  environment.real_paths.set(
    join(pi_copy, 'bin/pi'),
    join(pi_copy, 'lib/node_modules/@mariozechner/pi-coding-agent/dist/cli.js'),
  );
  const moved = await update_advisory(
    pi.status_recipe,
    join(pi_copy, 'bin/pi'),
    '0.73.1',
    environment,
    pi.account_install,
  );
  expect(moved![local_action]).toMatchObject({
    source: { package: '@earendil-works/pi-coding-agent' },
  });
  Object.assign(environment, { install_bundled: undefined });
  // Where the vendors' own installers put Kimi and Grok.
  for (const [kind, target] of [
    ['kimi_code', '.kimi-code/bin/kimi'],
    ['grok_build', '.grok/downloads/agent-host-2.0.25-linux-x86_64'],
  ] as const) {
    environment.real_paths.set('/found', join(custom.home, target));
    const { status_recipe } = built_in_driver_of(kind)!.manifest;
    expect(
      (await update_advisory(status_recipe, '/found', '2.0.0', environment))!.update_command,
    ).not.toBeNull();
  }
  const local = ['/custom/installer', 'update'];
  Object.assign(environment, { site_updater: () => local });
  const admin = await read('/site/unknown/tool');
  expect(admin[local_action]).toEqual({ command: local });
  expect(JSON.stringify(admin)).not.toContain(local[0]);
  environment.writable_prefixes.clear();
  Object.assign(environment, {
    install_bundled: () => {
      throw new Error('probes never install');
    },
  });
  expect(updates_beside_active_files(await read(npm))).toBe(true);
  // An npm copy of the account itself also stays as it is, because open agents read its files.
  environment.writable_prefixes.add(prefix);
  environment.registry_versions.set('@anthropic-ai/claude-code', '2.0.0');
  const beside = await read(npm);
  expect(updates_beside_active_files(beside)).toBe(true);
  expect(beside).toMatchObject({ latest_version: '2.0.0', update_available: true });
  expect(environment.commands).toEqual([]);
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
      { kind: 'npm', package: 'test-tool' },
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
    await expect(publish()).rejects.toThrow('does not start');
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
    // A copy made in place of the person's npm install serves until the person passes it.
    const packaged = (folder: string, value: string) => {
      const files = join(folder, 'lib/node_modules/test-tool');
      mkdirSync(files, { recursive: true });
      writeFileSync(join(files, 'package.json'), JSON.stringify({ version: value }));
      writeFileSync(join(files, 'cli'), '', { mode: 0o755 });
      mkdirSync(join(folder, 'bin'), { recursive: true });
      rmSync(join(folder, 'bin/claude'), { force: true });
      symlinkSync('../lib/node_modules/test-tool/cli', join(folder, 'bin/claude'));
      return join(folder, 'bin/claude');
    };
    const own = packaged(join(home, 'node'), '3.0.0');
    const copy = packaged(dirname(dirname(executable())), '4.0.0');
    writeFileSync(join(dirname(dirname(copy)), 'source'), JSON.stringify([own, realpathSync(own)]));
    const found = () =>
      backend_executable_path('claude', { HOME: home, PATH: join(home, 'node/bin') });
    expect(found()).toBe(copy);
    expect(await person_program(copy)).toBe(own);
    packaged(join(home, 'node'), '4.0.1');
    expect(found()).toBe(own);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('a first install is the last choice, only a right program counts as found, and an archive is checked', async () => {
  const { home, install, find } = account();
  const environment = new RecordingBackendProbeEnvironment();
  environment.user_local_npm_prefix = () => join(home, '.local');
  let fails = true;
  environment.run = async (args) => {
    if (args[0] !== 'npm') return { exit_code: 0, standard_output: '1.0.0', standard_error: '' };
    const prefix = args[args.indexOf('--prefix') + 1]!;
    mkdirSync(join(prefix, 'bin'), { recursive: true });
    writeFileSync(join(prefix, 'bin', 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    return { exit_code: fails ? 1 : 0, standard_output: '', standard_error: '' };
  };
  const first_install = (runs_own_script?: boolean) =>
    install_bundled(
      environment,
      'claude',
      { kind: 'npm', package: 'test-tool', runs_own_script },
      null,
      { timeout_seconds: 5 },
    );
  const own_npm: boolean[] = [];
  Object.assign(environment, {
    npm_command: async (options: { private: boolean }) => {
      own_npm.push(options.private);
      return ['npm'];
    },
  });
  const root = join(home, '.local/share/regular-staff-agents/backends/claude');
  try {
    // A failure before the switch leaves no copy and no folder.
    expect((await first_install()).exit_code).toBe(1);
    expect(find()).toBeNull();
    expect(readdirSync(root)).toEqual([]);
    // A killed run leaves its folder. The next install removes it, and never one that still runs.
    const run_of = (name: string, pid: number) => {
      mkdirSync(join(root, name));
      writeFileSync(join(root, name, '.installing'), String(pid));
    };
    run_of('release-dead00', spawnSync('true').pid);
    run_of('release-alive0', process.ppid);
    // One that cannot be removed holds nothing up.
    run_of('release-stuck0', spawnSync('true').pid);
    mkdirSync(join(root, 'release-stuck0/held/in'), { recursive: true });
    chmodSync(join(root, 'release-stuck0/held'), 0o500);
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await first_install()).exit_code).toBe(1);
    expect(readdirSync(root).sort()).toEqual(['release-alive0', 'release-stuck0']);
    expect(warned).toHaveBeenCalled();
    warned.mockRestore();
    chmodSync(join(root, 'release-stuck0/held'), 0o700);
    for (const name of readdirSync(root)) rmSync(join(root, name), { recursive: true });
    fails = false;
    expect((await first_install()).exit_code).toBe(0);
    // Only the engine's own npm limits install scripts to the one package that needs its script.
    expect((await first_install(true)).exit_code).toBe(0);
    expect(own_npm.slice(-2)).toEqual([false, true]);
    const copy = find()!;
    expect(copy.startsWith(root + '/release-')).toBe(true);
    // An agent from an earlier version is in the earlier folder. That path still leads to it.
    const earlier = join(home, '.local/share/panels/backends');
    mkdirSync(dirname(earlier));
    renameSync(dirname(root), earlier);
    const at_old_name = find()!;
    expect(at_old_name.startsWith(earlier)).toBe(true);
    // Only an installed home or join moves the folder of the account, and never a test home.
    const mac = process.platform === 'darwin';
    const usual = (name: string) =>
      join(home, mac ? 'Library/Application Support' : '.local/share', name);
    const homes = mac ? ['RegularStaff', 'PanelsHome'] : ['regular-staff-home', 'panels-home'];
    const [now, before] = homes.map((name) => join(usual(name), 'machine/data'));
    expect(moves_agent_programs(join(home, 'try/machine/data'), home, 'https://home.example')).toBe(
      false,
    );
    expect(moves_agent_programs(now!, home, 'https://home.example')).toBe(true);
    expect(moves_agent_programs(before!, home, 'https://home.example')).toBe(true);
    mkdirSync(before!, { recursive: true });
    expect(moves_agent_programs(before!, home, 'https://home.example')).toBe(true);
    expect(moves_agent_programs(now!, home, 'https://home.example')).toBe(false);
    if (!mac) {
      // A joined machine beside a home in a chosen folder moves nothing before that home does.
      const joined = join(home, '.local/share/regular-staff-machine/data');
      const works_for = (root: string) =>
        moves_agent_programs(
          joined,
          home,
          executor_link_socket_path(join(home, root, 'data/planner.db')),
        );
      rmSync(usual(homes[1]!), { recursive: true });
      expect(works_for('Deployments/Panels/current')).toBe(false);
      expect(works_for('.local/share/regular-staff-home')).toBe(true);
      mkdirSync(before!, { recursive: true });
    }
    mkdirSync(join(dirname(before!), 'providers'));
    expect(moves_agent_programs(before!, home, 'https://home.example')).toBe(false);
    rmSync(usual(homes[1]!), { recursive: true });
    // An agent that runs during the move keeps its program also after an update of it.
    const used = join(earlier, 'claude/release-used00');
    mkdirSync(used);
    writeFileSync(join(used, 'source'), 'x');
    const end_run = retain_release(join(used, 'bin/claude'));
    move_agent_programs(join(home, '.local'));
    move_agent_programs_back(join(home, '.local'));
    expect(realpathSync(earlier)).toBe(earlier);
    move_agent_programs(join(home, '.local'));
    move_agent_programs(join(home, '.local'));
    expect(find()).toBe(copy);
    expect(realpathSync(join(earlier, 'claude/current/bin/claude'))).toBe(realpathSync(copy));
    await prune_releases(root);
    expect(existsSync(join(root, 'release-used00'))).toBe(true);
    end_run();
    await vi.waitFor(() => expect(existsSync(join(root, 'release-used00'))).toBe(false));
    // The person's own copy wins as soon as it is there, and ours stays for when it goes.
    const own = install('.volta/bin');
    expect(find()).toBe(own);
    rmSync(own);
    expect(find()).toBe(copy);
    // A copy that replaced a release's tool outlives that tool. One that replaced the person's
    // own tool does not come back after the person removed it.
    const source = join(root, 'current/source');
    writeFileSync(source, 'bundled');
    expect(find()).toBe(copy);
    writeFileSync(source, JSON.stringify([own, own]));
    expect(find()).toBeNull();

    const program = (folder: string, help: string) =>
      writeFileSync(install(folder, 'fx'), `#!/bin/sh\necho '${help}'\n`);
    const fx = () =>
      backend_executable_path('fx', { HOME: home, PATH: `${join(home, 'bin')}:/usr/bin:/bin` });
    program('bin', 'fx terminal JSON viewer');
    expect(fx()).toBeNull();
    program('.volta/bin', '  acp   Serve the agent over ACP');
    expect(fx()).toBe(join(home, '.volta/bin/fx'));
    expect(readFileSync(join(home, 'bin/fx'), 'utf8')).toContain('JSON viewer');
    // The vendor's own place, which no PATH names.
    const grok = install('.grok/bin', 'grok');
    expect(backend_executable_path('grok', { HOME: home, PATH: '/nonexistent' })).toBe(grok);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }

  // An archive installs only whole, over HTTPS and with the published checksum.
  const packed = account();
  const machine = new RecordingBackendProbeEnvironment();
  machine.user_local_npm_prefix = () => join(packed.home, '.local');
  machine.run = async () => ({
    exit_code: 0,
    standard_output: '0.1.0',
    standard_error: '',
  });
  packed.install('packed', 'tool');
  const file = join(packed.home, 'tool.tar.gz');
  await create({ gzip: true, file, cwd: join(packed.home, 'packed') }, ['tool']);
  const bytes = readFileSync(file);
  const digest = createHash('sha256').update(bytes).digest('hex');
  let list = '';
  let answer = () => new Response(bytes);
  const asked: string[] = [];
  let newest = '/releases';
  vi.stubGlobal('fetch', async (url: URL) => {
    asked.push(url.href);
    if (url.pathname === '/releases/latest')
      return new Response(null, { status: 302, headers: { location: newest } });
    if (url.pathname.startsWith('/releases')) return new Response('a page');
    if (url.pathname === '/latest') return new Response('v1.2\n');
    return url.pathname.endsWith('.sha256') ? new Response(list) : answer();
  });
  const in_the_text = { address: 'https://vendor.test/latest', pattern: /^(v[\d.]+)/ };
  const publish = (version: ArchiveAccountInstall['version'] = in_the_text) =>
    install_bundled(
      machine,
      'tool',
      {
        kind: 'archive',
        version,
        platforms: { 'linux-x64': 'here', 'darwin-arm64': 'here' },
        archive: 'https://vendor.test/{version}/tool-{platform}.tar.gz',
        checksum: 'https://vendor.test/{version}/tool-{platform}.tar.gz.sha256',
        program: 'tool',
      },
      null,
      { timeout_seconds: 1 },
    );
  const tool_root = join(packed.home, '.local/share/regular-staff-agents/backends/tool');
  try {
    await expect(publish()).rejects.toThrow('no checksum');
    expect(asked.some((url) => url.endsWith('.tar.gz'))).toBe(false);
    list = `${'0'.repeat(64)}  tool-here.tar.gz\n`;
    await expect(publish()).rejects.toThrow('does not match');
    list = `${digest}  tool-here.tar.gz\n`;
    answer = () =>
      new Response(null, { status: 302, headers: { location: 'http://vendor.test/' } });
    await expect(publish()).rejects.toThrow('away from HTTPS');
    answer = () =>
      new Response(bytes.subarray(0, 40), { headers: { 'content-length': String(bytes.length) } });
    await expect(publish()).rejects.toThrow('before its end');
    answer = () => new Response(bytes, { headers: { 'content-length': String(2 ** 40) } });
    await expect(publish()).rejects.toThrow('more than expected');
    const failing = (error: Error) => () =>
      new Response(new ReadableStream({ start: (stream) => stream.error(error) }));
    answer = failing(Object.assign(new Error('write'), { code: 'ENOSPC' }));
    await expect(publish()).rejects.toThrow('disk of this machine is full');
    // A stream that never ends holds the install no longer than its limit.
    answer = () => new Response(new ReadableStream());
    await expect(publish()).rejects.toThrow('did not finish');
    expect(readdirSync(tool_root)).toEqual([]);
    answer = () => new Response(bytes);
    expect((await publish()).exit_code).toBe(0);
    expect(readFileSync(join(tool_root, 'current/bin/tool'), 'utf8')).toBe('#!/bin/sh\n');
    // The version can also be named only by the address that the vendor redirects to.
    const in_the_address: ArchiveAccountInstall['version'] = {
      address: 'https://vendor.test/releases/latest',
      pattern: /\/tag\/(v[\d.]+)$/,
      from: 'final_address',
    };
    await expect(publish(in_the_address)).rejects.toThrow('did not name a current version');
    newest = '/releases/tag/v1.2';
    expect((await publish(in_the_address)).exit_code).toBe(0);
  } finally {
    vi.unstubAllGlobals();
    rmSync(packed.home, { recursive: true, force: true });
  }
});
