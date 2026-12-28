import { staff_ready } from '../staff.ts';
import { home_command_wrapper } from '../../../installation/logic/home.ts';
import { STAFF_LAUNCHER } from '../../../installation/commands.ts';
import { afterEach, expect, test, vi } from 'vitest';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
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
    const bin = join(root, 'bin');
    await mkdir(bin);
    const environment = {
      HOME: root,
      SHELL: '/bin/bash',
      PLAN_APP_ROOT: root,
      PATH: bin + ':/usr/bin',
    };
    const machine = join(root, 'machine/data');
    const profile = join(root, '.bash_profile');
    await writeFile(profile, 'export PATH="$HOME/bin:/usr/bin:/bin"\n');
    await writeFile(join(bin, 'panels'), '#!/bin/sh\n', { mode: 0o755 });
    expect(await staff_ready(environment, machine)).toBe(false);
    await writeFile(join(bin, 'staff'), STAFF_LAUNCHER, { mode: 0o755 });
    expect(await staff_ready({ ...environment, PATH: '/other:' + bin }, machine)).toBe(false);
    const ready = await staff_ready(environment, machine);
    await writeFile(profile, 'export PATH="$HOME/.local/bin:$HOME/bin:/usr/bin:/bin"\n');
    const local = join(root, '.local/bin/staff');
    await mkdir(join(root, '.local/bin'), { recursive: true });
    await writeFile(local, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    expect(await staff_ready(environment, machine)).toBe(false);
    await mkdir(join(root, 'app/bin'), { recursive: true });
    await writeFile(join(root, 'app/bin/panels'), '#!/bin/sh\n', { mode: 0o755 });
    await writeFile(local, home_command_wrapper(root, 'staff'));
    expect(await staff_ready(environment, machine)).toBe(true);
    expect(await staff_ready(environment, join(root, 'other/machine/data'))).toBe(false);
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
