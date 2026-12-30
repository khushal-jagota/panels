import { LINUX_HOME } from './contracts.ts';
import { once } from 'node:events';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { create as create_tar } from 'tar';
import type { ChildProcess } from 'node:child_process';
import { expect, test, vi } from 'vitest';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import { run_release_command } from './process.ts';
import { extract_git_export } from './archive.ts';
import { build_exported_app, check_packaged_node } from './build.ts';
import type { AppManifest } from './contracts.ts';

const cleanup = vi.hoisted(() => ({ after: undefined as ((path: unknown) => void) | undefined }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...actual,
    rm: async (...args: Parameters<typeof actual.rm>) => {
      await actual.rm(...args);
      cleanup.after?.(args[0]);
    },
  };
});

test.skipIf(process.platform !== 'linux')(
  'release commands join their own close and retain the original abort and deadline',
  async () => {
    const owner = new ChildProcesses(),
      controller = new AbortController();
    const native_spawn = owner.spawn.bind(owner),
      spawned = vi.spyOn(owner, 'spawn');
    const deadline = performance.now() / 1000 + 15;
    const execution = { child_processes: owner, signal: controller.signal, deadline };
    let pending: Promise<unknown> | undefined;
    const run = (script: string, allow_nonzero = false) => {
      pending = run_release_command(
        [process.execPath, '-e', script],
        { timeout_seconds: null, allow_nonzero },
        execution,
      );
      return pending;
    };
    try {
      const unrelated = owner.spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
        stdio: 'ignore',
      });
      await once(unrelated, 'spawn');
      expect(await run('process.stdout.write("out");process.stderr.write("err")')).toEqual({
        code: 0,
        stdout: 'out',
        stderr: 'err',
      });
      expect(await run('process.exitCode=7', true)).toEqual({ code: 7, stdout: '', stderr: '' });
      const cleanup_controller = new AbortController();
      const cleanup_reason = new Error('Abort during completed command cleanup');
      cleanup.after = () => cleanup_controller.abort(cleanup_reason);
      try {
        pending = run_release_command(
          [process.execPath, '-e', 'process.stdout.write("completed")'],
          { timeout_seconds: null },
          { ...execution, signal: cleanup_controller.signal },
        );
        await expect(pending).rejects.toBe(cleanup_reason);
      } finally {
        cleanup.after = undefined;
      }
      const signals = vi.spyOn(process, 'kill');
      try {
        await expect(run('process.stderr.write("rejected");process.exitCode=7')).rejects.toThrow(
          'rejected',
        );
        expect(signals).not.toHaveBeenCalled();
      } finally {
        signals.mockRestore();
      }
      const reason = new Error('Recorded build abort');
      spawned.mockImplementationOnce((command, args, options) => {
        const child = native_spawn(command, args, options);
        controller.abort(reason);
        return child;
      });
      await expect(run('setInterval(()=>{},1000)')).rejects.toBe(reason);
      expect((spawned.mock.results.at(-1)!.value as ChildProcess).signalCode).toBe('SIGKILL');
      expect(unrelated.exitCode).toBeNull();
      const before = spawned.mock.calls.length;
      await expect(run('throw Error("must not launch")')).rejects.toBe(reason);
      expect(spawned).toHaveBeenCalledTimes(before);
      const clock = vi.spyOn(performance, 'now').mockReturnValue((deadline + 1) * 1000);
      try {
        await expect(
          run_release_command(
            [process.execPath, '-e', 'throw Error("expired")'],
            { timeout_seconds: null },
            { ...execution, signal: new AbortController().signal },
          ),
        ).rejects.toThrow('release operation exceeded its time budget');
        expect(spawned).toHaveBeenCalledTimes(before);
      } finally {
        clock.mockRestore();
      }
    } finally {
      owner.force_kill(performance.now() / 1000 + 5);
      await pending?.catch(() => {});
      await owner.settled();
      spawned.mockRestore();
    }
  },
  20_000,
);

test('source export retains its original deadline through spool cleanup and removes output', async () => {
  const root = await mkdtemp(join(tmpdir(), 'panels-source-cleanup-'));
  const owner = new ChildProcesses(),
    controller = new AbortController();
  let pending: Promise<void> | undefined, restore_clock: (() => void) | undefined;
  const deadline = performance.now() / 1000 + 10;
  try {
    await mkdir(join(root, 'source'));
    await writeFile(join(root, 'source/payload'), 'private source');
    await create_tar({ cwd: join(root, 'source'), file: join(root, 'source.tar') }, ['payload']);
    cleanup.after = () => {
      const clock = vi.spyOn(performance, 'now').mockReturnValue((deadline + 1) * 1000);
      restore_clock = () => clock.mockRestore();
      cleanup.after = undefined;
    };
    pending = extract_git_export(join(root, 'source.tar'), join(root, 'output'), {
      child_processes: owner,
      signal: controller.signal,
      deadline,
    });
    await expect(pending).rejects.toThrow('release operation exceeded its time budget');
    await expect(stat(join(root, 'output'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    cleanup.after = undefined;
    restore_clock?.();
    owner.force_kill(performance.now() / 1000 + 5);
    await pending?.catch(() => {});
    await owner.settled();
    await rm(root, { recursive: true, force: true });
  }
}, 15_000);

test('builder isolates npm configuration and retains its deadline through final cleanup', async () => {
  const root = await mkdtemp(join(tmpdir(), 'panels-build-cleanup-'));
  const owner = new ChildProcesses();
  const execution = {
    child_processes: owner,
    signal: new AbortController().signal,
    deadline: performance.now() / 1000 + 30,
  };
  let pending: Promise<AppManifest> | undefined, restore_clock: (() => void) | undefined;
  const source = join(root, 'source'),
    candidate = join(root, 'candidate');
  try {
    // Matching the major alone lets two builders ship different patch versions.
    const node = join(candidate, 'node/bin/node');
    await mkdir(dirname(node), { recursive: true });
    await writeFile(node, '#!/bin/sh\necho v26.0.0\n', { mode: 0o755 });
    await expect(check_packaged_node(candidate, execution)).rejects.toThrow('but contains v26.0.0');
    await rm(candidate, { recursive: true });
    await mkdir(join(source, 'server/cli'), { recursive: true });
    await writeFile(
      join(source, 'server/cli/main.ts'),
      await readFile(new URL('../../cli/main.ts', import.meta.url)),
    );
    await chmod(join(source, 'server/cli/main.ts'), 0o755);
    for (const name of [
      'server/environments/release/migration_graph.json',
      'server/core/database/application_schema.json',
    ]) {
      await mkdir(dirname(join(source, name)), { recursive: true });
      await writeFile(
        join(source, name),
        await readFile(new URL('../../../' + name, import.meta.url)),
      );
    }
    await mkdir(join(source, 'server/etc'));
    await writeFile(join(source, 'server/etc/keep'), 'source-owned directory');
    for (const name of ['server', 'web']) {
      await mkdir(join(source, name), { recursive: true });
      const metadata = {
        name: `fixture-${name}`,
        version: '1.0.0',
        scripts: {
          build:
            'node -e \'const fs=require("node:fs");if(fs.existsSync("../server/etc/npmrc")||!fs.existsSync("../server/etc/keep"))throw Error("npm configuration cleanup failed");process.stderr.write("private npm configuration passed");process.exit(23)\'',
        },
      };
      await writeFile(join(source, name, 'package.json'), JSON.stringify(metadata));
      await writeFile(
        join(source, name, 'package-lock.json'),
        JSON.stringify({ lockfileVersion: 3, packages: { '': metadata } }),
      );
    }
    for (const args of [
      ['init', '-q', source],
      ['-C', source, 'add', '.'],
      [
        '-C',
        source,
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        'commit',
        '-qm',
        'private source',
      ],
    ])
      await run_release_command(['git', ...args], { timeout_seconds: null }, execution);
    const sha = (
      await run_release_command(
        ['git', '-C', source, 'rev-parse', 'HEAD'],
        { timeout_seconds: null },
        execution,
      )
    ).stdout.trim();
    pending = build_exported_app(
      source,
      {
        requested_sha: sha,
        candidate_app: candidate,
        install_dependencies: true,
        target: LINUX_HOME,
      },
      { public_cli_entrypoint: 'server/cli/main.ts' },
      execution,
    );
    await expect(pending).rejects.toThrow(/^web: [^]*private npm configuration passed/);
    await expect(stat(candidate)).rejects.toMatchObject({ code: 'ENOENT' });
    // The server packages fail while npm still installs the web packages.
    const web_ended = join(root, 'web-ended');
    for (const [name, preinstall] of [
      ['server', 'echo the first failure >&2; exit 24'],
      ['web', `sleep 2; pwd > ${web_ended}; exit 25`],
    ] as const)
      for (const file of ['package.json', 'package-lock.json']) {
        const metadata = { name: `fixture-${name}`, version: '1.0.0', scripts: { preinstall } };
        await writeFile(
          join(source, name, file),
          JSON.stringify(
            file === 'package.json'
              ? metadata
              : { lockfileVersion: 3, packages: { '': { ...metadata, hasInstallScript: true } } },
          ),
        );
      }
    await run_release_command(
      ['git', '-C', source, '-c', 'user.name=Test', '-c', 'user.email=test@example.com'].concat([
        'commit',
        '-qam',
        'failing packages',
      ]),
      { timeout_seconds: null },
      execution,
    );
    const failing = (
      await run_release_command(
        ['git', '-C', source, 'rev-parse', 'HEAD'],
        { timeout_seconds: null },
        execution,
      )
    ).stdout.trim();
    pending = build_exported_app(
      source,
      {
        requested_sha: failing,
        candidate_app: candidate,
        install_dependencies: true,
        target: LINUX_HOME,
      },
      { public_cli_entrypoint: 'server/cli/main.ts' },
      execution,
    );
    await expect(pending).rejects.toThrow(/^server: [^]*the first failure/);
    await expect(stat((await readFile(web_ended, 'utf8')).trim())).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect((await readdir(root)).sort()).toEqual(['source', 'web-ended']);
    cleanup.after = (path) => {
      if (
        typeof path !== 'string' ||
        dirname(path) !== root ||
        !basename(path).startsWith('.candidate-')
      )
        return;
      const clock = vi.spyOn(performance, 'now').mockReturnValue((execution.deadline + 1) * 1000);
      restore_clock = () => clock.mockRestore();
      cleanup.after = undefined;
    };
    pending = build_exported_app(
      source,
      {
        requested_sha: failing,
        candidate_app: candidate,
        install_dependencies: false,
        target: LINUX_HOME,
      },
      { public_cli_entrypoint: 'server/cli/main.ts' },
      execution,
    );
    await expect(pending).rejects.toThrow('release operation exceeded its time budget');
    await expect(stat(candidate)).rejects.toMatchObject({ code: 'ENOENT' });
  } finally {
    cleanup.after = undefined;
    restore_clock?.();
    owner.force_kill(performance.now() / 1000 + 5);
    await pending?.catch(() => {});
    await owner.settled();
    await rm(root, { recursive: true, force: true });
  }
}, 40_000);
