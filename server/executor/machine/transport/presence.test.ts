import { shell_commands } from '../staff.ts';
import { execFileSync } from 'node:child_process';
import { STAFF_LAUNCHER, update_home_command } from '../../../installation/commands.ts';
import { afterEach, expect, test, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MachineLeaseLoop, MachinePresence, type MachineLeaseOptions } from './presence.ts';

afterEach(() => {
  vi.useRealTimers();
});

// Risk: no lease starts the Manager cleanup, or its failure stops the Ticket cleanup.
async function check_manager_cleanup_after_lease() {
  const root = await mkdtemp(join(tmpdir(), 'presence-lease-'));
  try {
    const install = join(root, 'Deployments/Panels/current');
    const socket = join(install, 'data/executor-link/server.sock');
    const machine = join(root, '.local/share/panels/executor-typescript/data');
    const runtime = join(machine, 'updates/releases/candidate');
    const bin = join(runtime, 'bin');
    await mkdir(bin, { recursive: true });
    const environment = {
      HOME: root,
      SHELL: '/bin/bash',
      REGULAR_STAFF_APP_ROOT: runtime,
      REGULAR_STAFF_EXECUTOR_ROOT: machine,
      PATH: bin + ':/usr/bin:/bin',
    };
    const staff_ready = async (input: NodeJS.ProcessEnv, url: string) =>
      (await shell_commands(input, url)).staff_command;
    const profile = join(root, '.bash_profile');
    await writeFile(
      profile,
      'export PATH="$HOME/.local/bin:$HOME/.local/share/panels/executor-typescript/data/updates/releases/candidate/bin:$PATH"\n',
    );
    await writeFile(join(bin, 'panels'), '#!/bin/sh\n', { mode: 0o755 });
    expect(await staff_ready(environment, socket)).toBe(false);
    await writeFile(join(bin, 'staff'), STAFF_LAUNCHER, { mode: 0o755 });
    expect(await staff_ready({ ...environment, PATH: '/other:' + bin }, socket)).toBe(false);
    expect(await staff_ready(environment, 'https://home.example')).toBe(true);
    const local = join(root, '.local/bin/staff');
    await mkdir(join(root, '.local/bin'), { recursive: true });
    await writeFile(local, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    expect(await staff_ready(environment, socket)).toBe(false);
    await rm(local);
    await writeFile(profile, 'export PATH="$HOME/.local/bin:/usr/bin:/bin"\n');
    {
      const tools = join(root, '.local/bin');
      expect(await shell_commands(environment, 'https://home.example', 'linux')).toEqual({
        staff_command: true,
        panels_command: true,
        non_login_path: [bin, tools, '/usr/bin', '/bin'].join(':'),
      });
      const foreign = join(tools, 'panels');
      await writeFile(foreign, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      await writeFile(local, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
      expect(await shell_commands(environment, socket, 'linux')).toMatchObject({
        panels_command: false,
        staff_command: false,
      });
      expect(await shell_commands(environment, socket, 'darwin')).toEqual({
        panels_command: true,
        staff_command: false,
      });
      await rm(foreign);
      await rm(local);
      await writeFile(profile, 'exit 1\n');
      expect(await shell_commands(environment, socket)).toEqual({
        panels_command: true,
        staff_command: false,
      });
      await writeFile(profile, 'export PATH="$HOME/.local/bin:/usr/bin:/bin"\n');
    }
    await mkdir(join(install, 'app/bin'), { recursive: true });
    await writeFile(join(install, 'app/bin/panels'), '#!/bin/sh\necho "$PLAN_COMMAND_NAME $1"\n', {
      mode: 0o755,
    });
    const manual = new URL('../../../../ops/panels-environments/panels', import.meta.url);
    await writeFile(join(root, '.local/bin/panels'), await readFile(manual), { mode: 0o755 });
    expect(await shell_commands(environment, socket)).toEqual({
      panels_command: true,
      staff_command: false,
    });
    update_home_command(root, install);
    expect(
      execFileSync('/bin/bash', ['-lc', 'staff --help'], { env: environment, encoding: 'utf8' }),
    ).toBe('staff --help\n');
    expect(await staff_ready(environment, join(root, 'other/data/executor-link/server.sock'))).toBe(
      false,
    );
    expect(await staff_ready(environment, 'https://home.example')).toBe(false);
    await writeFile(
      profile,
      'echo greeting\nprintf hello\nexport PATH="$HOME/.local/bin:/usr/bin:/bin"\n',
    );
    const commands = await shell_commands(environment, socket, 'linux');
    expect(commands).toEqual({ panels_command: true, staff_command: true });
    const ready = commands.staff_command;
    const manager_cleanup = vi.fn(async () => {
      throw new Error('Manager folders are unreadable');
    });
    const ticket_cleanup = vi.fn(async () => {});
    const warn = vi.fn();
    const loop = new MachineLeaseLoop({
      staff_command: ready,
      can_sleep: () => false,
      client: {
        lease: async (request: { staff_command?: boolean }) => {
          expect(request.staff_command).toBe(true);
          return { mailbox_high_sequence: 0, update: { target: null, prefetch: null } };
        },
      },
      workspace_root: root,
      presence: new MachinePresence({} as never),
      driver_kinds: [],
      outbox: {
        pending_count: () => 0,
        pending_conversations: () => [],
        oldest_age_ms: () => null,
      },
      journal: { poll_cursor: async () => 0, lower_poll_cursor: async () => false },
      runner: {
        working_turns: () => [],
        cleanup_uncertainties: [],
        refresh_worker_cleanup: async () => {},
        cleanup_workspaces: ticket_cleanup,
      },
      deleted_manager_folders: { cleanup: manager_cleanup },
      updates: { offer() {} },
      warn,
    } as unknown as MachineLeaseOptions);
    expect(await loop.lease_once()).toBe(true);
    await loop.settled();
    expect(manager_cleanup).toHaveBeenCalledOnce();
    expect(ticket_cleanup).toHaveBeenCalledOnce();
    expect(warn.mock.calls).toEqual([[expect.stringContaining('Manager folders are unreadable')]]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test('cleanup skips logs-only folders and rereads states once a minute or when the list changes', async () => {
  vi.useFakeTimers({ toFake: ['performance'] });
  const root = await mkdtemp(join(tmpdir(), 'presence-'));
  try {
    await mkdir(join(root, 't_aaaaaaaa/logs'), { recursive: true });
    await mkdir(join(root, 't_bbbbbbbb'));
    await mkdir(join(root, 't_cccccccc/logs'), { recursive: true });
    await writeFile(join(root, 't_cccccccc/notes.md'), 'kept');
    // A folder that cannot be read stays listed, so cleanup still decides about it.
    await mkdir(join(root, 't_dddddddd'));
    await chmod(join(root, 't_dddddddd'), 0o000);
    const asked: string[][] = [];
    const cleaned: number[] = [];
    const clone_owners: string[] = [];
    let offline = false;
    const options = {
      simulators: { ticket_ids: async () => clone_owners },
      client: {
        async workspace_states(ids: readonly string[]) {
          asked.push([...ids]);
          if (offline) throw new Error('Home unreachable');
          return { states: [], at_vps_ms: 1_700_000_000_000 };
        },
      },
      workspace_root: root,
      deleted_manager_folders: { async cleanup() {} },
      runner: {
        async refresh_worker_cleanup() {},
        async cleanup_workspaces(_states: unknown, now: number) {
          cleaned.push(now);
        },
      },
      warn: (message: string) => {
        if (!offline) throw new Error(message);
      },
    } as unknown as MachineLeaseOptions;
    const loop = new MachineLeaseLoop(options);
    const pass = () => loop['cleanup_workspaces']();
    await pass();
    expect(asked).toEqual([['t_bbbbbbbb', 't_cccccccc', 't_dddddddd']]);
    expect(cleaned).toHaveLength(1);
    vi.advanceTimersByTime(59_000);
    await pass();
    expect(asked).toHaveLength(1);
    // A new folder is listed at once. A first file beside logs is listed within a minute.
    await mkdir(join(root, 't_eeeeeeee'));
    await pass();
    const listed = ['t_bbbbbbbb', 't_cccccccc', 't_dddddddd', 't_eeeeeeee'];
    expect(asked.at(-1)).toEqual(listed);
    expect(cleaned).toHaveLength(2);
    await writeFile(join(root, 't_aaaaaaaa/notes.md'), 'new');
    vi.advanceTimersByTime(59_000);
    await pass();
    expect(asked).toHaveLength(2);
    vi.advanceTimersByTime(1_000);
    await pass();
    expect(asked.at(-1)).toEqual(['t_aaaaaaaa', ...listed]);
    expect(cleaned).toHaveLength(3);
    vi.advanceTimersByTime(60_000);
    await pass();
    expect(asked).toHaveLength(4);
    expect(cleaned).toHaveLength(3);
    vi.advanceTimersByTime(530_000);
    await pass();
    expect(asked).toHaveLength(5);
    expect(cleaned).toHaveLength(3);
    vi.advanceTimersByTime(20_000);
    await pass();
    expect(asked).toHaveLength(6);
    expect(cleaned).toHaveLength(4);
    for (const name of listed)
      await chmod(join(root, name), 0o700).then(() =>
        rm(join(root, name), { recursive: true, force: true }),
      );
    await rm(join(root, 't_aaaaaaaa/notes.md'));
    const before_empty = Math.floor(Date.now() / 1000);
    await pass();
    expect(asked).toHaveLength(6);
    expect(cleaned).toHaveLength(5);
    expect(cleaned.at(-1)).toBeGreaterThanOrEqual(before_empty);

    clone_owners.push('t_aaaaaaaa', 't_bbbbbbbb');
    offline = true;
    await pass();
    expect(cleaned).toHaveLength(5);
    offline = false;
    await pass();
    expect(asked.at(-1)).toEqual(clone_owners);
    expect(cleaned).toHaveLength(6);
  } finally {
    await chmod(join(root, 't_dddddddd'), 0o700).catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
  await check_manager_cleanup_after_lease();
  await check_near_and_away();
});

// Risk: each call to a silent home waits, or a home that is back still counts as away.
/** A silent home costs one ping, and only an accepted lease ends "away". */
async function check_near_and_away(): Promise<void> {
  let answers = false;
  const ping = vi.fn(async () => {
    if (!answers) throw new Error('silent');
  });
  const loop = new MachineLeaseLoop({
    can_sleep: () => false,
    client: {
      ping,
      lease: async () => {
        if (!answers) throw new Error('silent');
        return { mailbox_high_sequence: 0, update: { target: null, prefetch: null } };
      },
      workspace_states: async () => ({ states: [], at_vps_ms: 0 }),
    },
    workspace_root: join(tmpdir(), 'no-such-folder'),
    presence: new MachinePresence({} as never),
    driver_kinds: [],
    outbox: { pending_count: () => 0, pending_conversations: () => [], oldest_age_ms: () => null },
    journal: { poll_cursor: async () => 0, lower_poll_cursor: async () => false },
    runner: {
      working_turns: () => [],
      cleanup_uncertainties: [],
      refresh_worker_cleanup: async () => {},
      cleanup_workspaces: async () => {},
    },
    deleted_manager_folders: { cleanup: async () => {} },
    updates: { offer() {} },
    warn() {},
  } as unknown as MachineLeaseOptions);
  answers = true;
  await loop.lease_once();
  expect(await loop.near()).toBe(true);
  answers = false;
  expect(await Promise.all([loop.near(), loop.near()])).toEqual([false, false]);
  expect(await loop.near()).toBe(false);
  expect(ping).toHaveBeenCalledTimes(2);
  answers = true;
  expect(await loop.near()).toBe(false);
  await loop.lease_once();
  expect(await loop.near()).toBe(true);
  answers = false;
  await loop.lease_once();
  expect(await loop.near()).toBe(false);
  expect(ping).toHaveBeenCalledTimes(3);
  await loop.settled();
}
