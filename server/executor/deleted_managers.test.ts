// Risk: a wrong "deleted" destroys the folder of a Manager that exists. No other test covers it.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { TestClock } from '../core/clock.ts';
import { OWNER } from '../core/contracts.ts';
import { createReadAccess } from '../core/database/index.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import {
  archive_manager_rows,
  create_manager,
  delete_manager_rows,
  set_manager_settled,
} from '../managers/data.ts';
import { fixture, fixture_path, now } from '../tests/ticket_fixture.ts';
import { deleted_manager_ids } from './data/deleted_managers.ts';
import { ExecutorPaths } from './machine/configuration.ts';
import { chat_folders, make_chat_folder } from './machine/login_folders/chat_folders.ts';
import { DeletedChatFolders } from './machine/runner/deleted_chat_folders.ts';
import {
  DeletedManagerFolders,
  type DeletedManagerFoldersOptions,
} from './machine/runner/deleted_manager_folders.ts';

const clock = new TestClock(new Date(now * 1000).toISOString());
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'deleted-managers-'));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

function home() {
  const database = fixture();
  database.write((tx) => {
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','sample-primary',NULL)",
    );
    for (const machine_id of [ORIGINAL_MAC_MACHINE_ID, HOME_MACHINE_ID])
      tx.run(
        'INSERT INTO executor_incarnations(executor_incarnation,first_leased_at_ms,machine_id) VALUES(?,1,?)',
        [`run-on-${machine_id}`, machine_id],
      );
  });
  return {
    database,
    /** A Manager that ran on each of these machines. */
    manager(title: string, machines = [ORIGINAL_MAC_MACHINE_ID]) {
      return database.write((tx) => {
        const { id } = create_manager(tx, { title, project_id: 'project_vylo', clock });
        for (const machine_id of machines)
          tx.run(
            "INSERT INTO executor_child_assignments(executor_incarnation,child_id,conversation_id,principal_kind,principal_id,created_at_ms,closed_at_ms) VALUES(?,?,?,'manager',?,1,2)",
            [`run-on-${machine_id}`, `child-${id}`, `chat-${id}`, id],
          );
        return id;
      });
    },
    remove: (id: string) => database.write((tx) => delete_manager_rows(tx, id, now)),
    process: (id: string, machine_id: string, closed_at_ms: number | null) =>
      database.write((tx) =>
        tx.run(
          'UPDATE executor_child_assignments SET closed_at_ms=? WHERE principal_id=? AND executor_incarnation=?',
          [closed_at_ms, id, `run-on-${machine_id}`],
        ),
      ),
    deleted: (ids: string[], machine_id = ORIGINAL_MAC_MACHINE_ID) =>
      database.read((sql) => deleted_manager_ids(sql, machine_id, ids)),
  };
}

function check_named_managers() {
  const { database, manager, remove, process, deleted } = home();
  const [active, settled, archived, failed, gone, moved] = [
    'Active',
    'Settled',
    'Archived',
    'Failed delete',
    'Gone',
    'Moved',
  ].map((title) => manager(title, [ORIGINAL_MAC_MACHINE_ID, HOME_MACHINE_ID])) as string[];
  const never_ran = manager('Never ran', []);
  const migrated = manager('Migrated');
  const old_id = `si_${migrated!.slice(2)}`;
  const renamed = manager('Renamed');
  database.write((tx) => {
    tx.run('INSERT INTO manager_id_replacements VALUES(?,?)', [old_id, migrated]);
    tx.run("INSERT INTO manager_id_replacements VALUES('si_garden',?)", [renamed]);
    set_manager_settled(tx, settled!, { settled: true, principal: OWNER, clock });
    archive_manager_rows(tx, archived!, { principal: OWNER, now });
  });
  expect(() =>
    database.write((tx) => {
      delete_manager_rows(tx, failed!, now);
      throw new Error('The write failed.');
    }),
  ).toThrow('The write failed.');
  const asked = [
    ...[active, settled, archived, failed, gone, moved, never_ran, migrated, renamed],
    ...[old_id, 'si_garden', 'm_unknown1', 'si_unknown1', 'notes'],
  ] as string[];
  expect(deleted(asked)).toEqual([]);

  process(moved!, ORIGINAL_MAC_MACHINE_ID, null);
  for (const id of [gone, moved, never_ran, migrated]) remove(id!);
  // The process on the first machine holds back the folder there, and only there.
  expect(deleted(asked)).toEqual([gone, migrated, old_id].sort());
  expect(deleted(asked, HOME_MACHINE_ID)).toEqual([gone, moved, migrated, old_id].sort());
  process(moved!, ORIGINAL_MAC_MACHINE_ID, 3);
  expect(deleted(asked)).toEqual([gone, moved, migrated, old_id].sort());
}

async function check_restored_backup() {
  const { database, manager, remove, deleted } = home();
  const before = manager('Before the backup');
  const deleted_before = manager('Deleted before the backup');
  remove(deleted_before);
  const backup = join(root, 'backup.db');
  const source = new BetterSqlite3(fixture_path(database), { readonly: true });
  await source.backup(backup).finally(() => source.close());
  // Both ran after the backup. The machine still has their folders.
  const after = manager('After the backup');
  remove(before);
  const ids = [before, deleted_before, after];
  expect(deleted(ids)).toEqual([before, deleted_before].sort());

  const restored = createReadAccess(backup);
  try {
    expect(restored.read((sql) => deleted_manager_ids(sql, ORIGINAL_MAC_MACHINE_ID, ids))).toEqual([
      deleted_before,
    ]);
  } finally {
    restored.close();
  }
}

async function check_folder_removal() {
  vi.useFakeTimers({ toFake: ['performance'] });
  const paths = new ExecutorPaths(root);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'kept.md'), 'kept');
  const folder = (id: string) => {
    mkdirSync(join(paths.managers, id, 'logs'), { recursive: true });
    writeFileSync(join(paths.managers, id, 'notes.md'), 'notes');
    symlinkSync(outside, join(paths.managers, id, 'link'));
  };
  for (const id of ['m_gone', 'm_lives', 'm_runs']) folder(id);
  symlinkSync(outside, join(paths.managers, 'm_link'));
  writeFileSync(join(paths.managers, 'm_file'), 'kept');
  const has = (id: string) => existsSync(join(paths.managers, id));
  let answers: (readonly string[] | null | Error)[] = [];
  let served = false;
  let running = ['m_runs'];
  const asked: (readonly string[])[] = [];
  const warnings: string[] = [];
  const folders = new DeletedManagerFolders({
    paths,
    keeps_folders: () => served,
    client: {
      async deleted_manager_ids(ids) {
        asked.push(ids);
        const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
    children: () => running.map((id) => ({ owner: { kind: 'manager', id } })),
    warn: (message) => warnings.push(message),
  } satisfies DeletedManagerFoldersOptions);
  const pass = () => {
    vi.advanceTimersByTime(60_000);
    return folders.cleanup(new AbortController().signal);
  };
  const all_stay = () =>
    expect(['m_gone', 'm_lives', 'm_runs'].map(has)).toEqual([true, true, true]);

  // The home's own folders are never asked about.
  served = true;
  answers = [['m_gone', 'm_lives', 'm_runs']];
  await pass();
  expect(asked).toEqual([]);
  served = false;
  // No answer: a home from before the question, and one that cannot be reached.
  answers = [null];
  await pass();
  expect(asked).toEqual([['m_gone', 'm_lives', 'm_runs']]);
  all_stay();
  answers = [new Error('Home unreachable')];
  await expect(pass()).rejects.toThrow('Home unreachable');
  all_stay();
  // The second answer takes back the first, or does not arrive.
  answers = [['m_gone'], []];
  await pass();
  all_stay();
  answers = [['m_gone'], new Error('Home unreachable')];
  await pass();
  all_stay();
  expect(warnings).toHaveLength(1);

  answers = [['m_gone', 'm_runs', 'm_another']];
  await pass();
  expect(['m_gone', 'm_lives', 'm_runs', 'm_link', 'm_file'].map(has)).toEqual([
    false,
    true,
    true,
    true,
    true,
  ]);
  // One question a minute. A folder that a last process wrote again goes in the next one.
  folder('m_gone');
  const questions = asked.length;
  await folders.cleanup(new AbortController().signal);
  expect(asked).toHaveLength(questions);
  running = [];
  await pass();
  expect(['m_gone', 'm_lives', 'm_runs'].map(has)).toEqual([false, true, false]);
  expect(existsSync(join(outside, 'kept.md'))).toBe(true);
  expect(warnings).toHaveLength(1);

  // A folder that cannot go gives one warning for each reason.
  folder('m_gone');
  const locked = join(paths.managers, 'm_gone', 'logs');
  writeFileSync(join(locked, 'tools.md'), 'locked');
  chmodSync(locked, 0o500);
  await pass();
  await pass();
  expect(has('m_gone')).toBe(true);
  expect(warnings).toHaveLength(2);
  answers = [['m_gone'], new Error('Home unreachable')];
  await pass();
  expect(warnings).toHaveLength(3);
  chmodSync(locked, 0o700);
  answers = [['m_gone']];
  await pass();
  expect(has('m_gone')).toBe(false);
  expect(warnings).toHaveLength(3);
}

/** The private folder of a conversation goes with its Ticket or its Manager. */
async function check_conversation_folders() {
  vi.useFakeTimers({ toFake: ['performance'] });
  const executor_root = join(root, 'chats');
  mkdirSync(executor_root);
  const account = join(root, 'account');
  mkdirSync(join(account, 'skills'), { recursive: true });
  writeFileSync(join(account, 'skills/kept.md'), 'kept');
  const owners = {
    t_aaaaaaaa: [['PLAN_TICKET_ID', 't_aaaaaaaa']],
    t_bbbbbbbb: [['PLAN_TICKET_ID', 't_bbbbbbbb']],
    m_gone: [
      ['PLAN_ACTOR', 'manager'],
      ['PLAN_MANAGER_ID', 'm_gone'],
    ],
    chief: [['PLAN_ACTOR', 'chief']],
  };
  const chats = Object.entries(owners).map(([owner, identity_environment_variables]) => {
    const start = {
      conversation_id: `chat-${owner}`,
      role_materials: { identity_environment_variables },
    };
    const path = make_chat_folder(executor_root, { program: 'fake' }, start as never);
    symlinkSync(join(account, 'skills'), join(path, 'skills'));
    return path;
  });
  let deleted: string[] = [];
  let running = ['chat-t_aaaaaaaa'];
  let stops = true;
  const stopped: string[] = [];
  const warnings: string[] = [];
  const cleanup = new DeletedChatFolders({
    chats: () =>
      chat_folders(executor_root, { program: 'fake' }).map((chat) => ({
        ...chat,
        stop: async () => {
          if (!stops) throw new Error('It runs.');
          stopped.push(chat.owner);
        },
      })),
    client: {
      workspace_states: async (ids) => ({
        states: ids.map((ticket_id) => ({ ticket_id, deleted: deleted.includes(ticket_id) })),
      }),
      deleted_manager_ids: async (ids) => ids.filter((id) => deleted.includes(id)),
    },
    children: () => running.map((conversation_id) => ({ reference: { conversation_id } })) as never,
    forget_answers: () => {},
    warn: (message) => void warnings.push(message),
  });
  const pass = async () => {
    vi.advanceTimersByTime(60_000);
    await cleanup.cleanup(new AbortController().signal);
    return chats.map((path) => existsSync(path));
  };
  expect(await pass()).toEqual([true, true, true, true]);
  deleted = ['t_aaaaaaaa', 'm_gone'];
  stops = false;
  expect(await pass()).toEqual([true, true, true, true]);
  expect(await pass()).toEqual([true, true, true, true]);
  expect(warnings).toHaveLength(1);
  stops = true;
  expect(await pass()).toEqual([true, true, false, true]);
  running = [];
  expect(await pass()).toEqual([false, true, false, true]);
  expect(stopped).toEqual(['m_gone', 't_aaaaaaaa']);
  expect(existsSync(join(account, 'skills/kept.md'))).toBe(true);
}

test('only the folder of a deleted Manager goes, on a clear answer from the home', async () => {
  check_named_managers();
  await check_restored_backup();
  await check_folder_removal();
  await check_conversation_folders();
});
