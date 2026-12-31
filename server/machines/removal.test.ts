import { execFileSync, spawn } from 'node:child_process';
import {
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, expect, test, vi } from 'vitest';
import * as workspace from '../ticket_workspaces/filesystem/safety.ts';
import { createApp } from '../app.ts';
import { RealClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { flock } from '../core/locks/flock.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { OWNER, type Principal } from '../core/contracts.ts';
import { executor_link_socket_path, open_executor_link } from '../core/http/executor_link.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import type { Message } from '../conversation/runtime/contracts.ts';
import { RecipientDeliveryStale } from '../message_delivery/contracts.ts';
import { begin_message_attempt } from '../message_delivery/data/messages.ts';
import { PromptDeliveryQueued } from '../conversation/contracts.ts';
import { add_first_accounts } from '../agent_accounts/index.ts';
import { list_removal_notices } from '../agent_accounts/removal_notices.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { issue_launch_token } from '../agent_identity/data.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { credential_path, write_credential } from '../executor/credential_file.ts';
import type { WireValue } from '../executor/contracts.ts';
import { ExecutorPaths } from '../executor/machine/configuration.ts';
import { KeptWorkSearch } from '../executor/machine/removal/kept_work.ts';
import { server_install_root, usual_server_roots } from '../executor/machine/server_move/logic.ts';
import { order_removal, removal_order } from '../executor/machine/removal/order.ts';
import { copy_folder, store_folder } from '../connections/replica/saved.ts';
import { COPY_MARKER } from '../skills/native_publication.ts';
import {
  remove_once,
  server_confirms_removal,
  type RemovalState,
} from '../executor/machine/removal/run.ts';
import {
  comeback_line,
  crontab_with,
} from '../executor/machine/runtime/service_manager_comeback.ts';
import { MachineHttpClient } from '../executor/machine/transport/http.ts';
import { MachineLeaseLoop, MachinePresence } from '../executor/machine/transport/presence.ts';
import { HomeExecutorRegistry } from '../executor/registry.ts';
import { SERVER_LOCATION_HEADER } from '../server_link/contracts.ts';
import { MachineServerLink } from '../server_link/machine.ts';
import {
  configure_conversation_start,
  start_ticket_conversation,
  worker_resolve,
} from '../runtime/conversation_start.ts';
import {
  create,
  edit,
  fixture,
  fixture_path,
  manager,
  now,
  read,
} from '../tests/ticket_fixture.ts';
import { agent_machine_id } from './conversation_machine.ts';
import { list_machines } from './data.ts';
import { register_machine } from './executor_credentials.ts';
import { machine_lease_request, seed_machine_lease } from './fixture.ts';
import { MachineRemovals, removal_problems, removed_machines_with_work } from './removal.ts';
import { read_work, write_work_destination } from '../work_moves/data.ts';
import { awaited_ticket_files } from '../tickets/data/index.ts';
import { read_awaited_home, write_awaited_home } from '../work_moves/homes_data.ts';
import { move_work } from '../work_moves/service.ts';
import {
  interrupt_operations,
  read_active_operations,
  resume_moves_with_messages,
  run_operation,
} from '../work_moves/operations.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function folder(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rm-')));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function git(cwd: string, ...args: string[]): void {
  const identity = ['-c', 'user.name=Fern', '-c', 'user.email=fern@example.test'];
  execFileSync('git', [...identity, ...args], { cwd, stdio: 'ignore' });
}
const identity = (executor_incarnation: string) => ({
  ...machine_lease_request().identity,
  executor_incarnation,
  connection_generation: 0,
});
const PLATFORM = process.platform === 'darwin' ? 'darwin' : 'linux';
const LOST = '22222222-2222-4222-8222-222222222222';

/** A server with its home machine and a second one, "Studio Mac". */
function setup() {
  const database = fixture();
  const path = fixture_path(database);
  configure_conversation_start(database, { db_path: path, workspace_root: dirname(path) });
  const grant = database.write((tx) => {
    seed_machine_lease(tx, HOME_MACHINE_ID);
    return register_machine(tx, 'Studio Mac', 'darwin');
  });
  const { machine_id } = grant;
  const system = new InMemoryConversationSystem();
  const registry = new HomeExecutorRegistry(database, new RealClock(), {
    db_path: path,
    changes: new ChangeSignal(),
    media_signal: new AbortController().signal,
  });
  database.read((sql) => registry.load(sql));
  const kept_work = vi.fn(async (): Promise<WireValue<'KeptWork'>> => ({ items: [], count: 0 }));
  registry.kept_work = kept_work;
  const removals = new MachineRemovals({ database, system, registry, now: () => now });
  const lease = (at: number) =>
    database.write((tx) => {
      seed_machine_lease(tx, machine_id, at);
      tx.run(
        "UPDATE machine_presence SET last_lease_at_ms=?,executor_incarnation=?,lease_json=json_set(lease_json,'$.removes_itself',json('true')) WHERE machine_id=?",
        [at, LOST, machine_id],
      );
    });
  const listed = () => database.read((sql) => list_machines(sql).map(({ name }) => name));
  return {
    database,
    path,
    system,
    registry,
    removals,
    grant,
    machine_id,
    kept_work,
    lease,
    listed,
  };
}

// Risk: a machine leaves the list with work that only it has, or two machines work on one Ticket.
test('Remove and "gone" lose no work that is not pushed, and a lost machine that comes back starts nothing', async () => {
  await check_work_only_here();
  await check_remove();
  const s = setup();
  const { database, system, machine_id } = s;
  s.lease(0);
  const ticket = create(database);
  const agents = { waits: manager(database, 'Billing'), lost: manager(database, 'Website') };
  const list = { sha256: 'a'.repeat(64), byte_count: 1 };
  database.write((tx) => {
    tx.run('UPDATE tickets SET machine_id=? WHERE id=?', [machine_id, ticket.id]);
    for (const id of Object.values(agents))
      tx.run('INSERT INTO agents(agent_key,machine_id) VALUES(?,?)', [`manager_${id}`, machine_id]);
    // The Boss works there too. He has a row in `managers`, and he must go along one time.
    tx.run(
      "INSERT INTO agents(agent_key,conversation_id,machine_id) VALUES('manager_chief','conv_boss',?) ON CONFLICT(agent_key) DO UPDATE SET conversation_id='conv_boss',machine_id=excluded.machine_id",
      [machine_id],
    );
    write_awaited_home(tx, agents.waits, { move_id: 'move', list, note: 'It waits here.' });
  });
  const old = (
    await start_ticket_conversation(
      system,
      database,
      read(database, ticket.id),
      worker_resolve(database, read(database, ticket.id)),
      { conversation_id: 'conv_lost', now },
    )
  ).conversation_id;
  // The Ticket pushed its first branch, and the server knows only its checkout.
  const repositories = folder();
  const origin = join(repositories, 'origin.git');
  const pushed = join(repositories, 'pushed');
  const published_branch = `ticket/${ticket.id}-workspace-0123456789ab`;
  git(repositories, 'init', '--bare', origin);
  git(repositories, 'clone', origin, pushed);
  git(pushed, 'commit', '--allow-empty', '-m', 'base');
  git(pushed, 'push', 'origin', `HEAD:refs/heads/${published_branch}`);
  git(pushed, 'push', 'origin', `HEAD:refs/heads/ticket/${ticket.id}-second`);
  git(pushed, 'push', 'origin', `HEAD:refs/heads/ticket/${ticket.id}0-other`);
  const published_revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: pushed })
    .toString()
    .trim();
  database.write((tx) => {
    tx.run(
      "INSERT INTO project_repositories(id,project_id,name,repository_url,ticket_use,created_at) VALUES('shop','project_vylo','shop',?,'main',0)",
      [origin],
    );
    tx.run("UPDATE tickets SET project_id='project_vylo' WHERE id=?", [ticket.id]);
    tx.run(
      "INSERT INTO ticket_repositories(ticket_id,name,repository_url,created_at) VALUES(?,'shop-server',?,0)",
      [ticket.id, origin],
    );
    tx.run('INSERT INTO ticket_workspace_conversations VALUES(?,?,?,?)', [
      old,
      ticket.id,
      machine_id,
      '0123456789ab-and-more',
    ]);
  });
  const say = (text: string, sender: Principal | null) =>
    system.send(old, text_message_content(text), { sender_label: 'x', sender, mode: 'queue' });
  await say('The first task', null);
  expect(await say('Three', OWNER)).toBeInstanceOf(PromptDeliveryQueued);
  issue_launch_token(database, old);
  database.write((tx) => {
    tx.run('INSERT INTO executor_incarnations VALUES(?,1,NULL,?,NULL)', [LOST, machine_id]);
    tx.run("INSERT INTO machine_runs VALUES(?,?,'child','ticket',?,1,0,'open',?)", [
      old,
      LOST,
      ticket.id,
      machine_id,
    ]);
    for (const state of ['waiting', 'delivered'])
      tx.run(
        "INSERT INTO executor_commands(command_id,executor_incarnation,operation,command_json,state,created_at_ms,machine_id) VALUES(?,?,'write_prompt',?,?,1,?)",
        [
          state,
          LOST,
          JSON.stringify({
            command_sequence: 1,
            command_id: state,
            created_at_vps_ms: 1,
            child_command: null,
            model_list_request: { backend_key: 'codex', refresh: false },
          }),
          state,
          machine_id,
        ],
      );
  });
  const lost_manager = { kind: 'manager', id: agents.lost } as const;
  database.write((tx) => {
    tx.run(
      "INSERT INTO executor_commands(command_id,executor_incarnation,operation,command_json,state,created_at_ms,machine_id) SELECT 'start',executor_incarnation,'start',command_json,'finished',1,machine_id FROM executor_commands WHERE command_id='delivered'",
    );
    // The machine took the prompt of "Two", and only the start of the agent for "Three".
    for (const [text, sender, state, command] of [
      ['One', OWNER, 'sending', 'waiting'],
      ['Two', OWNER, 'sending', 'delivered'],
      ['Three', OWNER, 'sending', 'start'],
      ['Four', lost_manager, 'waiting', null],
      ['Five', OWNER, 'waiting', null],
    ] as const) {
      save_message(tx, text, old, { kind: 'ticket', id: ticket.id }, sender, state);
      if (command !== null)
        tx.run(
          'INSERT INTO message_commands SELECT ?,message_order,attempt_id FROM messages WHERE message_id=?',
          [command, text],
        );
    }
    // A Stop of a person that nobody confirmed holds the queue. The stop of an earlier move does not.
    tx.run("UPDATE agents SET conversation_id='conv_site' WHERE agent_key=?", [
      `manager_${agents.lost}`,
    ]);
    save_message(tx, 'Seven', 'conv_boss', { kind: 'chief', id: 'chief' }, OWNER, 'waiting');
    save_message(tx, 'Six', 'conv_site', lost_manager, OWNER, 'waiting');
    for (const [conversation_id, reason] of [
      [old, 'work_moved'],
      ['conv_site', 'explicit_interrupt'],
    ] as const) {
      tx.run(
        "INSERT OR IGNORE INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at,machine_id) VALUES(?,'codex','/x','full',1,?)",
        [conversation_id, machine_id],
      );
      tx.run(
        "INSERT INTO conversation_turn_cancellations(id,conversation_id,turn_number,child_id,operation,subsystem,reason,requested_at_ms) VALUES(?,?,1,'child','cancel','x',?,1)",
        [conversation_id, conversation_id, reason],
      );
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES(?,'request','stop',1,'cancel','unknown',?)",
        [conversation_id, conversation_id],
      );
    }
    tx.run(
      "INSERT INTO manager_schedules(id,actor_kind,actor_id,name,timing,ticket,next_at) VALUES('s','chief','chief','Water','{}',?,1)",
      [JSON.stringify({ input: { machine_id }, machine: 'Studio Mac' })],
    );
  });
  expect(s.removals.view(machine_id)).toMatchObject({
    available: false,
    work: [
      { id: ticket.id, home: null },
      { kind: 'chief', id: 'chief', home: 'machine' },
      { title: 'Billing', home: 'server' },
      { title: 'Website', home: 'machine' },
      { kind: 'schedule', title: 'Water' },
    ],
  });
  await expect(s.removals.gone(machine_id, null)).rejects.toThrow('Choose a machine');
  s.lease(Number.MAX_SAFE_INTEGER);
  await expect(s.removals.gone(machine_id, HOME_MACHINE_ID)).rejects.toThrow('answers again');
  s.lease(0);
  const logins = [{ service_name: 'Fictional Notes', account_name: 'Studio' }];
  database.write((tx) =>
    tx.run(
      "INSERT INTO connection_copies(machine_id,account_id,service_name,account_name,sent_at) VALUES(?,'a_1','Fictional Notes','Studio',1)",
      [machine_id],
    ),
  );
  expect(s.removals.view(machine_id)).toMatchObject({ logins });

  // A failure after the write must not hold the work back.
  vi.spyOn(system, 'leave_removed_machine').mockRejectedValueOnce(new Error('no answer'));
  const operation = await s.removals.gone(machine_id, HOME_MACHINE_ID);
  expect(operation!.items).toHaveLength(4);
  expect(operation!.items.filter(({ owner }) => owner.kind === 'chief')).toHaveLength(1);
  expect(s.listed()).not.toContain('Studio Mac');
  expect(database.read(removed_machines_with_work)).toMatchObject([{ count: 0, logins }]);
  expect(read(database, ticket.id)).toMatchObject({
    machine_id: HOME_MACHINE_ID,
    conversation_id: null,
  });
  database.read((sql) => {
    expect(
      sql.get('SELECT published_branch,published_revision FROM tickets WHERE id=?', [ticket.id]),
    ).toEqual({ published_branch, published_revision });
    expect(sql.get('SELECT published_branch,published_revision FROM ticket_repositories')).toEqual({
      published_branch,
      published_revision,
    });
    const { move_note } = awaited_ticket_files(sql, ticket.id)!;
    expect(move_note).toContain(`ticket/${ticket.id}-second, ${published_branch}`);
    expect(move_note).toContain(`checkout of shop-server starts from branch ${published_branch}`);
    expect(move_note).not.toContain('0-other');
    expect(
      sql.get(
        "SELECT json_extract(ticket,'$.input.machine_id') AS machine_id FROM manager_schedules",
      ),
    ).toEqual({ machine_id: HOME_MACHINE_ID });
    for (const id of Object.values(agents))
      expect(agent_machine_id(sql, { kind: 'manager', id })).toBe(HOME_MACHINE_ID);
    expect(read_awaited_home(sql, agents.waits)).toMatchObject({ list });
    expect(read_awaited_home(sql, agents.lost)).toBeNull();
    // A command that possibly arrived is not refused as if it never went out.
    expect(
      sql.all(
        'SELECT command_id,state FROM executor_commands WHERE machine_id=? ORDER BY command_id',
        [machine_id],
      ),
    ).toEqual([
      { command_id: 'delivered', state: 'expired' },
      { command_id: 'start', state: 'finished' },
      { command_id: 'waiting', state: 'withdrawn' },
    ]);
    expect(sql.get('SELECT stop_state FROM machine_runs')).toEqual({ stop_state: 'closed' });
    expect(sql.get('SELECT 1 FROM agent_launch_tokens')).toBeUndefined();
  });
  // A delivery that was on its way ends late. It writes nothing for a message that left.
  const messages = () =>
    database.read((sql) =>
      sql.all<{ text: string; place: string | null; held: number | null }>(
        "SELECT message_id AS text,conversation_id AS place,json_extract(payload,'$.stop_unconfirmed') AS held FROM messages ORDER BY message_order",
      ),
    );
  const left = messages();
  const late = { sender_message_id: 'One', sender: OWNER } as Message;
  expect(() => begin_message_attempt(database, old, [late])).toThrow(RecipientDeliveryStale);
  expect(messages()).toEqual(left);
  // The server stops before the work starts. The next start brings the messages of a person along.
  interrupt_operations({ database });
  for (const resumed of resume_moves_with_messages(database))
    await run_operation({ ...s, now: () => now, principal: OWNER }, resumed);
  const fresh = read(database, ticket.id).conversation_id!;
  expect(
    system
      .observations(fresh)
      .map(({ text }) => text)
      .join(),
  ).toContain('This is a fresh conversation');
  const conversation_of = (id: string) =>
    database.read((sql) =>
      sql.get<{ id: string }>('SELECT conversation_id AS id FROM agents WHERE agent_key=?', [
        `manager_${id}`,
      ]),
    )!.id;
  const site = conversation_of(agents.lost);
  const boss = conversation_of('chief');
  expect(site).not.toBe('conv_site');
  expect(boss).not.toBe('conv_boss');
  expect(messages()).toEqual([
    { text: 'One', place: fresh, held: null },
    { text: 'Two', place: old, held: null },
    { text: 'Three', place: fresh, held: null },
    { text: 'Four', place: old, held: null },
    { text: 'Five', place: fresh, held: null },
    { text: 'Seven', place: boss, held: null },
    { text: 'Six', place: site, held: 1 },
  ]);
  expect(database.read(read_active_operations)).toEqual([]);

  // The machine comes back, with one commit that it never pushed.
  const { path } = s;
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: path,
    REGULAR_STAFF_TEST_MODE: '1',
  });
  const app = await createApp(config, { database, executor: s.registry });
  cleanups.push(() => app.close());
  await app.ready();
  const socket = executor_link_socket_path(path);
  const server_link = await open_executor_link(app.server, socket);
  cleanups.push(() => server_link?.close());
  const home = folder();
  const paths = new ExecutorPaths(join(home, 'data'));
  mkdirSync(paths.spool, { recursive: true, mode: 0o700 });
  await write_credential(credential_path(paths.root), s.grant.credential);
  const link = new MachineServerLink(paths.root, socket);
  const client = new MachineHttpClient(socket, machine_id, identity(LOST), { server_link: link });
  cleanups.push(async () => {
    await client.stop({ deadline: performance.now() / 1000 + 5 });
    await client.settled();
  });
  await client.use_saved_credential(credential_path(paths.root));
  const identify = async () => (await app.inject('/api/server-link')).json();
  const { server_id } = await link.prepare(identify);
  const row = () =>
    database.read((sql) => sql.get('SELECT * FROM tickets WHERE id=?', [ticket.id]));
  const before = row();
  const seal = vi.fn();
  const loop = new MachineLeaseLoop({
    can_sleep: () => false,
    client,
    workspace_root: paths.ticket_folders,
    presence: new MachinePresence(identity(LOST)),
    outbox: { pending_count: () => 0, pending_conversations: () => [], oldest_age_ms: () => null },
    journal: { poll_cursor: async () => 0, lower_poll_cursor: async () => false },
    runner: {
      admission_stopped: false,
      cleanup_uncertainties: [],
      legacy_cleanup_notice: null,
      working_turns: () => [],
      refresh_worker_cleanup: async () => {},
      cleanup_workspaces: async () => {},
      seal,
    },
    deleted_manager_folders: { cleanup: async () => {} },
    updates: { offer: () => {} },
    driver_kinds: ['codex'],
    replaced: () => {},
    on_failure: () => {},
    warn: () => {},
    known_server: () => link.current().server_id,
    removed: (id) => order_removal(paths, { server_id: id }),
  });
  expect(await loop.lease_once()).toBe(false);
  expect(seal).toHaveBeenCalled();
  expect(await removal_order(paths)).toEqual({ server_id });
  await expect(client.poll_commands(0, 0, new AbortController().signal)).rejects.toMatchObject({
    status: 410,
    code: 'machine_removed',
  });
  for (const late of [
    `conversations/${old}/items`,
    'commands/outcomes',
    'workspaces/setup',
    'reads',
  ])
    expect(
      await client.sessions.request(
        {
          loop: 'items',
          method: 'POST',
          path: `/api/executor/${late}`,
          body: Buffer.from('{}'),
          timeout: 10,
        },
        client.headers,
        async (response) => {
          response.resume();
          return response.statusCode;
        },
      ),
      late,
    ).toBe(410);
  expect(row()).toEqual(before);

  const checkout = join(paths.ticket_folders, ticket.id, 'worktree');
  mkdirSync(dirname(checkout), { recursive: true });
  git(home, 'clone', origin, checkout);
  git(checkout, 'commit', '--allow-empty', '-m', 'base');
  git(checkout, 'push', 'origin', 'HEAD');
  git(checkout, 'commit', '--allow-empty', '-m', 'only here');
  const skills = join(home, '.claude/skills');
  mkdirSync(join(paths.skills, 'x'), { recursive: true });
  mkdirSync(skills, { recursive: true });
  symlinkSync(join(paths.skills, 'x'), join(skills, 'ours'));
  writeFileSync(join(skills, 'mine'), 'the person made it');
  for (const [name, source] of [
    ['x', join(paths.skills, 'x')],
    ['y', '/another/machine/skills/y'],
  ] as const) {
    mkdirSync(join(skills, name));
    writeFileSync(join(skills, name, COPY_MARKER), source);
  }
  const programs = join(home, '.local/bin');
  mkdirSync(programs, { recursive: true });
  writeFileSync(join(programs, 'systemctl'), `#!/bin/sh\necho "$@" >> ${home}/systemctl.log\n`, {
    mode: 0o755,
  });
  // Only fakes and these tools, so that no case can sign out the login of the person who runs it.
  const machine_path = join(home, 'machine-path');
  mkdirSync(machine_path);
  for (const tool of ['git', 'rm'])
    symlinkSync(
      process.env
        .PATH!.split(':')
        .map((folder) => join(folder, tool))
        .find((path) => existsSync(path))!,
      join(machine_path, tool),
    );
  const start_file = join(home, '.config/systemd/user/ours.service');
  mkdirSync(dirname(start_file), { recursive: true });
  writeFileSync(start_file, `[Service]\nEnvironment="PLAN_EXECUTOR_ROOT=${paths.root}"\n`);
  // Another installation of the account uses the same scratch root.
  const scratch = (name: string) => join(home, '.pw', name);
  for (const name of [`${ticket.id}-0a1b2c`, 't_zzzzzzzz-0a1b2c'])
    mkdirSync(scratch(name), { recursive: true });
  const remove = (state: RemovalState = {}) =>
    remove_once(
      {
        paths,
        executor_id: machine_id,
        revision: 'b'.repeat(40),
        panels_server_url: socket,
        environment: { PATH: `${programs}:${machine_path}`, HOME: home },
      },
      new AbortController().signal,
      state,
    );
  // An added account signs out before its folder goes. The first account stays signed in.
  const login = join(paths.root, 'agent-accounts/claude/acc_work');
  const login_file = join(login, '.credentials.json');
  /** Another login, so how the one before it ended says nothing. */
  const sign_in = () => {
    rmSync(join(paths.root, 'removed-agent-accounts'), { recursive: true, force: true });
    mkdirSync(login, { recursive: true });
    writeFileSync(login_file, '{"claudeAiOauth":{"refreshToken":"invented"}}');
  };
  sign_in();
  const repository = join(home, 'repository');
  git(home, 'clone', origin, repository);
  const claude = (exit: number, then = ':') =>
    writeFileSync(
      join(programs, 'claude'),
      `#!/bin/sh
[ "$1" = --version ] && echo "99.0.0 (Claude Code)" && exit 0
[ "$2" = status ] && [ ! -f "$CLAUDE_CONFIG_DIR/.credentials.json" ] && echo '{"loggedIn": false}' && exit 1
[ "$2" = logout ] && [ -f "$CLAUDE_CONFIG_DIR/.credentials.json" ] && echo "$CLAUDE_CONFIG_DIR" >> ${home}/sign-outs.log && ${then} && exit ${exit}
exit 1
`,
      { mode: 0o755 },
    );
  // The fake program is in the temporary home, so the real process code can run it.
  vi.stubEnv('VITEST', undefined);
  cleanups.push(() => vi.unstubAllEnvs());
  // The person hears of unsaved work in the first look, and the added account leaves meanwhile. A
  // sign-out that fails holds only its own login, for one hour.
  claude(1);
  const state: RemovalState = {};
  for (let tries = 1; tries <= 6; tries++) {
    expect(await remove(state), `try ${tries}`).toBe('kept');
    expect(existsSync(login_file), `try ${tries}`).toBe(tries < 6);
    expect(database.read(removed_machines_with_work), `try ${tries}`).toMatchObject([
      {
        count: 1,
        kept: [{ reason: expect.stringContaining('commits that are not pushed') }],
        erase_error: tries < 6 ? expect.stringContaining('The sign-out failed') : null,
      },
    ]);
    // Another look before ten minutes makes no try, because each one counts for the hour.
    if (tries === 1) expect(await remove(state)).toBe('kept');
    state.added_accounts = { ...state.added_accounts!, next_try: 0 };
  }
  const sign_outs = join(home, 'sign-outs.log');
  expect(readFileSync(sign_outs, 'utf8')).toBe(`${login}\n`.repeat(6));
  // Unsaved work in the login folder stays too, without the login.
  const work_folder = join(login, 'projects/unsaved');
  sign_in();
  const outside = join(home, 'outside.txt');
  writeFileSync(outside, 'keep');
  symlinkSync(outside, join(login, 'link'));
  git(repository, 'worktree', 'add', '--detach', work_folder, 'origin/HEAD');
  writeFileSync(join(work_folder, 'idea.txt'), 'only here');
  claude(0);
  const retry: RemovalState = {};
  const original = workspace.remove_anchored;
  let entries = 0;
  const interruption = vi
    .spyOn(workspace, 'remove_anchored')
    .mockImplementation(async (path, ...args) => {
      if (dirname(path) === login && ++entries === 2) throw new Error('Removal interrupted');
      await original(path, ...args);
    });
  try {
    expect(await remove(retry)).toBe('kept');
    expect(readdirSync(login)).toHaveLength(2);
    expect(database.read(removed_machines_with_work)).toMatchObject([
      { erase_error: 'Removal interrupted' },
    ]);
  } finally {
    interruption.mockRestore();
  }
  retry.added_accounts = { ...retry.added_accounts!, next_try: 0 };
  for (const look of ['first', 'after a restart, without the program']) {
    if (look !== 'first') rmSync(join(programs, 'claude'));
    expect(await remove(look === 'first' ? retry : {}), look).toBe('kept');
    expect(readdirSync(login), look).toEqual(['projects']);
    expect(readFileSync(outside, 'utf8')).toBe('keep');
    expect(readFileSync(join(work_folder, 'idea.txt'), 'utf8')).toBe('only here');
    expect(database.read(removed_machines_with_work), look).toMatchObject([
      { count: 2, erase_error: null },
    ]);
  }
  expect(database.read(removed_machines_with_work)[0]!.kept).toContainEqual(
    expect.objectContaining({ path: work_folder, reason: 'changes that are not committed' }),
  );
  rmSync(join(work_folder, 'idea.txt'));
  claude(0);
  // Risk: a machine that keeps work keeps the logins too, and the home says that it has none.
  const copy = copy_folder(paths.root);
  const copied = [join(copy, 'key'), join(store_folder(copy), 'connect.sqlite')];
  for (const path of copied) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, 'an invented login');
  }
  expect(await remove()).toBe('kept');
  expect(copied.filter((path) => existsSync(path))).toEqual([]);
  expect(existsSync(checkout)).toBe(true);
  expect(database.read(removed_machines_with_work)).toMatchObject([
    {
      name: 'Studio Mac',
      count: 1,
      kept: [
        { title: ticket.title, reason: expect.stringContaining('commits that are not pushed') },
      ],
    },
  ]);
  expect(existsSync(login)).toBe(false);
  git(checkout, 'push', 'origin', 'HEAD');
  // The restart made no second sign-out.
  expect(readFileSync(sign_outs, 'utf8')).toBe(`${login}\n`.repeat(7));
  rmSync(sign_outs);
  sign_in();
  // A link in the path can lead to the login of the person, so no sign-out may follow it.
  const person_login = join(home, 'of-the-person');
  for (const step of [
    'agent-accounts',
    'agent-accounts/claude',
    'agent-accounts/claude/acc_work',
  ]) {
    const from = join(paths.root, step);
    renameSync(from, person_login);
    symlinkSync(person_login, from);
    expect(await remove(), step).toBe('failed');
    expect(existsSync(join(home, 'sign-outs.log')), step).toBe(false);
    expect(existsSync(join(login, '.credentials.json')), step).toBe(true);
    expect(database.read(removed_machines_with_work)).toMatchObject([
      { erase_error: expect.stringContaining('is not a folder') },
    ]);
    rmSync(from);
    renameSync(person_login, from);
  }
  // The login file can be a link too. That account goes without a sign-out.
  const own_login = join(home, 'own-login.json');
  writeFileSync(own_login, 'of the person');
  mkdirSync(join(paths.root, 'agent-accounts/claude/acc_linked'));
  symlinkSync(own_login, join(paths.root, 'agent-accounts/claude/acc_linked/.credentials.json'));
  // Codex ends each saved login at the provider, so only a login that nobody else has signs out.
  const codex_login = (folder: string, token: string, other?: string) => {
    mkdirSync(folder, { recursive: true });
    const [login, saved] = [token, other].map((value) => ({ tokens: { refresh_token: value } }));
    writeFileSync(
      join(folder, 'auth.json'),
      JSON.stringify(other === undefined ? login : { ...login, other_sessions: [saved] }),
    );
  };
  codex_login(join(home, '.codex'), 'invented-person');
  const added_codex = join(paths.root, 'agent-accounts/codex');
  codex_login(join(added_codex, 'acc_copy'), 'invented-person');
  codex_login(join(added_codex, 'acc_saved'), 'invented-saved', 'invented-person');
  for (const twin of ['acc_twin', 'acc_twin_too'])
    codex_login(join(added_codex, twin), 'invented-twin');
  const own_codex = join(added_codex, 'acc_own');
  codex_login(own_codex, 'invented-own');
  writeFileSync(
    join(programs, 'codex'),
    `#!/bin/sh\n[ "$1" = logout ] && echo "$CODEX_HOME" >> ${home}/codex-sign-outs.log\necho 'Not logged in' >&2; exit 1\n`,
    { mode: 0o755 },
  );
  claude(1);
  expect(await remove()).toBe('failed');
  expect(existsSync(join(login, '.credentials.json'))).toBe(true);
  expect(database.read(removed_machines_with_work)).toMatchObject([
    { erase_error: expect.stringContaining('The sign-out failed for an account of Claude.') },
  ]);
  // Risk: the provider was away, so its session stays open, and the person never hears of it. The
  // program deleted its own login, and the last deletion of the machine takes the outcome.
  database.write((tx) => {
    add_first_accounts(tx, now);
    tx.run(
      "INSERT INTO agent_accounts(account_id,backend_key,owner_kind,owner_id,name,is_default,created_at) SELECT 'acc_work',backend_key,owner_kind,owner_id,'Work',0,created_at FROM agent_accounts WHERE account_id='claude'",
    );
  });
  claude(1, 'rm -f "$CLAUDE_CONFIG_DIR/.credentials.json"');
  // The folder of a conversation links to the home of the person, and can have a process.
  const chat = join(paths.root, 'agent-chats/hermes_agent', ticket.id, 'conversation');
  const shared = join(home, '.hermes/skills');
  for (const folder of [chat, shared]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(shared, 'mine'), 'of the person');
  symlinkSync(shared, join(chat, 'skills'));
  // Only Linux shows the home of a process.
  const env = { HERMES_HOME: chat };
  const chat_process = spawn('/bin/sleep', ['600'], { env, stdio: 'ignore' });
  cleanups.push(() => void chat_process.kill());
  if (PLATFORM === 'linux')
    writeFileSync(join(chat, 'gateway.pid'), JSON.stringify({ pid: chat_process.pid }));
  expect(await remove()).toBe('removed');
  if (PLATFORM === 'linux') expect(chat_process.signalCode).toBe('SIGTERM');
  expect(readFileSync(join(shared, 'mine'), 'utf8')).toBe('of the person');
  expect(database.read(list_removal_notices)).toMatchObject([
    {
      account_name: 'Work',
      machine_name: 'Studio Mac',
      text: expect.stringContaining('did not sign it out'),
    },
  ]);
  vi.unstubAllEnvs();
  expect(readFileSync(join(home, 'sign-outs.log'), 'utf8')).toBe(`${login}\n${login}\n`);
  const codex_calls = readFileSync(join(home, 'codex-sign-outs.log'), 'utf8').trim().split('\n');
  // The first of the twins goes without a sign-out. Then nobody else has the login of the second.
  const twins = ['acc_twin', 'acc_twin_too'].map((twin) => join(added_codex, twin));
  expect(codex_calls.filter((folder) => folder !== own_codex)).toEqual([
    expect.toSatisfy((folder: string) => twins.includes(folder)),
  ]);
  expect(codex_calls).toContain(own_codex);
  expect(readFileSync(own_login, 'utf8')).toBe('of the person');
  expect(existsSync(paths.root)).toBe(false);
  expect(existsSync(join(skills, 'ours'))).toBe(false);
  expect(existsSync(join(skills, 'mine'))).toBe(true);
  expect(existsSync(join(skills, 'x'))).toBe(false);
  expect(existsSync(join(skills, 'y'))).toBe(true);
  expect(database.read(removed_machines_with_work)).toEqual([]);

  expect(existsSync(scratch(`${ticket.id}-0a1b2c`))).toBe(false);
  expect(existsSync(scratch('t_zzzzzzzz-0a1b2c'))).toBe(true);
  if (PLATFORM === 'linux') {
    expect(existsSync(start_file)).toBe(false);
    expect(readFileSync(join(home, 'systemctl.log'), 'utf8')).toBe(
      '--user disable ours.service\n--user daemon-reload\n',
    );
  }

  // A deletion fails, stops and starts again. A broken checkout cannot be judged any more.
  // This saved removal already deleted a database when it stopped.
  const interrupted = join(home, 'after-database');
  mkdirSync(join(interrupted, 'data'), { recursive: true });
  const stranger = join(home, 'no-database');
  const person = join(home, 'person');
  mkdirSync(join(stranger, 'data'), { recursive: true });
  mkdirSync(person, { mode: 0o500 });
  symlinkSync(person, scratch('link'));
  mkdirSync(join(checkout, '.git'), { recursive: true });
  await write_credential(credential_path(paths.root), s.grant.credential);
  database.write((tx) => tx.run('UPDATE server_link SET move_number=1'));
  await new MachineServerLink(paths.root, socket).prepare(identify);
  await order_removal(paths, {
    server_id: server_id!,
    erasing: {
      start_file: null,
      start_file_target: null,
      servers: [
        { root: stranger, service: null },
        { root: interrupted, service: null },
      ],
      scratch: [scratch('link')],
      programs: [],
    },
  });
  writeFileSync(join(stranger, 'data/files'), 'whose is it?');
  expect(await remove()).toBe('failed');
  expect(statSync(person).mode & 0o777).toBe(0o500);
  expect(existsSync(scratch('link'))).toBe(false);
  expect(database.read(removed_machines_with_work)).toMatchObject([
    { name: 'Studio Mac', erase_error: expect.stringContaining(stranger) },
  ]);
  // A restored home lists the machine again. It must not work with folders missing.
  const removed_at = (at: number | null) =>
    database.write((tx) =>
      tx.run('UPDATE machines SET removed_at_ms=?,kept_work_json=NULL WHERE machine_id=?', [
        at,
        machine_id,
      ]),
    );
  removed_at(null);
  expect(await remove()).toBe('failed');
  expect(await removal_order(paths)).toMatchObject({ erasing: {} });
  expect(database.read(removal_problems).get(machine_id)).toContain('Folders are missing');
  removed_at(1);
  // An old server crashed, so only its log says that it moved. The deletion of its folder stops
  // beside the database, and the next try must still know whose server it was.
  const crashed = join(home, 'crashed');
  mkdirSync(crashed);
  const writer = new DatabaseSync(join(crashed, 'planner.db'));
  writer.exec('PRAGMA journal_mode=WAL');
  write_server_link(writer, server_id!, 0, 'active');
  writer.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  writer.exec("UPDATE server_link SET state='moved',server_url='https://new.example'");
  cpSync(crashed, join(stranger, 'data'), { recursive: true });
  writer.close();
  const old_database = join(stranger, 'data/planner.db');
  const blocker = old_database + '-x';
  mkdirSync(blocker);
  expect(await remove()).toBe('failed');
  expect(existsSync(old_database)).toBe(true);
  expect(existsSync(old_database + '-wal')).toBe(false);
  rmSync(blocker, { recursive: true });
  expect(await remove()).toBe('removed');
  expect(existsSync(stranger)).toBe(false);
  expect(existsSync(interrupted)).toBe(false);
  expect(existsSync(paths.root)).toBe(false);
  expect(database.read(removed_machines_with_work)).toEqual([]);
}, 60_000);

// Risk: a wrong address erased an app before. A machine erases itself only for its own server.
test('a machine erases itself only for its own server, not for a redirect, another server or an old one', async () => {
  await check_old_server_folders();
  await check_crontab_lines();
  const root = folder();
  const servers: Server[] = [];
  cleanups.push(() => servers.forEach((server) => server.close()));
  type Location = { server_id: string; move_number: number; state: string; server_url: unknown };
  const own = { server_id: 'own', move_number: 2, state: 'active', server_url: null };
  const removed = JSON.stringify({ error: { code: 'machine_removed', message: 'Removed.' } });
  const rows: [string, number, Location | null, string, boolean][] = [
    ['its own server', 410, own, removed, true],
    ['another server', 410, { ...own, server_id: 'other' }, removed, false],
    ['an old server', 410, { ...own, move_number: 1 }, removed, false],
    ['a server that moved', 410, { ...own, state: 'moved', server_url: '/x' }, removed, false],
    ['no server name', 410, null, removed, false],
    ['a redirect', 302, own, removed, false],
    ['another 410', 410, own, JSON.stringify({ error: { code: 'gone' } }), false],
    ['a restored old server', 403, own, removed, false],
  ];
  for (const [index, [name, status, location, body, expected]] of rows.entries()) {
    const socket = join(root, `${index}.sock`);
    const server = createServer((_request, response) => {
      const header = Buffer.from(JSON.stringify(location)).toString('base64url');
      response.writeHead(status, {
        ...(location && { [SERVER_LOCATION_HEADER]: header }),
        location: join(root, '0.sock'),
      });
      response.end(body);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    const machine = join(root, `machine-${index}`);
    const link = new MachineServerLink(machine, socket);
    await link.prepare(async () => own);
    const client = new MachineHttpClient(socket, 'machine', identity(LOST), { server_link: link });
    expect((await server_confirms_removal(client)) === true, name).toBe(expected);
    await client.stop({ deadline: performance.now() / 1000 + 5 });
  }
}, 20_000);

function save_message(
  tx: TransactionSql,
  text: string,
  conversation_id: string,
  recipient: { kind: string; id: string },
  sender: Principal,
  state: string,
) {
  tx.run(
    "INSERT INTO messages(message_id,conversation_id,recipient_kind,recipient_id,sender_kind,sender_id,target,state,attempt_id,payload) VALUES(?,?,?,?,?,?,'',?,?,?)",
    [
      text,
      conversation_id,
      recipient.kind,
      recipient.id,
      sender.kind,
      sender.id,
      state,
      text,
      JSON.stringify({ text, sender, sender_message_id: text }),
    ],
  );
}
function write_server_link(database: DatabaseSync, id: string, number: number, state: string) {
  database.exec(
    'CREATE TABLE server_link(singleton INTEGER,server_id TEXT,move_number INTEGER,server_url TEXT,state TEXT)',
  );
  database
    .prepare('INSERT INTO server_link VALUES(1,?,?,?,?)')
    .run(id, number, state === 'moved' ? 'https://new.example' : null, state);
}
// Risk: a change of Regular Staff's own crontab line loses or breaks a line of the person.
async function check_crontab_lines() {
  const user = { username: 'ada', uid: 1000 };
  const units = ['com.panels.home.machine', '50%'].map((name) => `/home/ada/units/${name}.service`);
  const own = '# my jobs\nMAILTO=""\n\n0 7 * * * date +\\%F';
  const lines = units.map((unit) => comeback_line(unit, user));
  const both = units.reduce((text, unit, index) => crontab_with(text, unit, lines[index]!), own);
  expect(both).toBe([own, ...lines, ''].join('\n'));
  expect(both).not.toMatch(/[^\\]%/);
  expect(crontab_with(both, units[0]!, null)).toBe([own, lines[1], ''].join('\n'));
  expect(crontab_with(own, units[0]!, null)).toBe(own);
  // The home and a joined machine write at the same moment, and a slow crontab makes them meet.
  const home = mkdtempSync(join(tmpdir(), 'crontab-'));
  try {
    const saved = join(home, 'crontab.txt');
    writeFileSync(saved, both);
    writeFileSync(
      join(home, 'crontab'),
      '#!/bin/sh\ncase $1 in -l) cat "$HOME/crontab.txt"; sleep 0.5;; -) cat > "$HOME/new.$$"; mv "$HOME/new.$$" "$HOME/crontab.txt";; esac\n',
      { mode: 0o755 },
    );
    const module = new URL(
      '../executor/machine/runtime/service_manager_comeback.ts',
      import.meta.url,
    ).href;
    const remove = (unit: string) => {
      const program = `import { remove_service_manager_comeback as remove } from ${JSON.stringify(module)}; process.exitCode = remove(${JSON.stringify(unit)}) ? 0 : 1;`;
      const child = spawn(process.execPath, ['--input-type=module', '-e', program], {
        env: { ...process.env, HOME: home, PATH: `${home}:/usr/bin:/bin` },
        stdio: 'inherit',
      });
      return new Promise((resolve) => child.once('exit', resolve));
    };
    // Another program that never ends holds nobody up without end.
    const held = openSync(home, 'r');
    flock(held, 'exclusive');
    expect(await remove(units[0]!)).toBe(1);
    expect(readFileSync(saved, 'utf8')).toBe(both);
    closeSync(held);
    expect(await Promise.all(units.map(remove))).toEqual([0, 0]);
    expect(readFileSync(saved, 'utf8')).toBe(own + '\n');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
// Risk: Remove deletes a server that did not move to the present home, or the only copy of a home.
async function check_old_server_folders() {
  const own = { server_id: 'own', highest_move_number: 2, server_url: '/s' };
  for (const [name, values, content, expected] of [
    ['moved to this home', ['own', 1, 'moved'], 'artifacts', []],
    ['database missing', ['own', 1, 'moved'], 'artifacts', ['']],
    ['still active', ['own', 1, 'active'], 'artifacts', ['']],
    ['another server', ['other', 1, 'moved'], 'artifacts', ['']],
    ['moved, not to a newer one', ['own', 2, 'moved'], 'artifacts', ['']],
    ['moved, with a whole home', ['own', 1, 'moved'], 'rules', ['m_fern']],
  ] as const) {
    const home = folder();
    for (const root of usual_server_roots(PLATFORM, home)) {
      mkdirSync(server_install_root(PLATFORM, home), { recursive: true });
      const data = join(root, 'data');
      mkdirSync(join(data, 'files/managers/m_fern', content), { recursive: true });
      const database = new DatabaseSync(join(data, 'planner.db'));
      const [server_id, number, state] = values;
      write_server_link(database, server_id, number, state);
      database.close();
      if (name === 'database missing') rmSync(join(data, 'planner.db'));
      const none = { only_here: async () => [] };
      const { items } = await new KeptWorkSearch({
        paths: new ExecutorPaths(join(home, 'machine')),
        home,
        tickets: none,
        managers: none,
        departures: { has_departed: async () => false },
        deleted_managers: async () => [],
        git: undefined,
        server: () => own,
      }).find(new AbortController().signal);
      expect(
        items.map(({ owner_id }) => owner_id),
        name,
      ).toEqual(expected);
      rmSync(root, { recursive: true });
    }
  }
}

/** Each row is one thing that a removal would lose, and that a push of one branch does not show. */
async function check_work_only_here() {
  const home = folder();
  const paths = new ExecutorPaths(join(home, 'data'));
  const ticket = join(paths.ticket_folders, 't_fern0000');
  const checkout = join(ticket, 'worktree');
  const none = { only_here: async () => [] };
  const reasons = async () => {
    const search = new KeptWorkSearch({
      paths,
      home,
      tickets: none,
      managers: none,
      departures: { has_departed: async () => false },
      deleted_managers: async () => ['m_gone'],
      git: undefined,
      server: () => ({ server_id: 'own', highest_move_number: 2, server_url: '/s' }),
    });
    return (await search.find(new AbortController().signal)).items.map(({ reason }) => reason);
  };
  const clone = (path: string) => {
    const origin = join(home, `${path.split('/').at(-1)}.git`);
    git(home, 'init', '--bare', origin);
    git(home, 'clone', origin, path);
    writeFileSync(join(path, '.gitignore'), 'node_modules\n.env\n');
    git(path, 'add', '.');
    git(path, 'commit', '-m', 'base');
    git(path, 'push', 'origin', 'HEAD');
  };
  mkdirSync(ticket, { recursive: true });
  clone(checkout);
  mkdirSync(join(checkout, 'node_modules/x'), { recursive: true });
  writeFileSync(join(checkout, 'node_modules/x/a.js'), '');
  for (const name of ['CLAUDE.md', 'AGENTS.md']) writeFileSync(join(ticket, name), '');
  expect(await reasons()).toEqual([]);
  const other = join(ticket, 'worktree/other');
  const rows: [string, () => void, () => void][] = [
    [
      'not pushed: side',
      () => {
        git(checkout, 'checkout', '-b', 'side');
        git(checkout, 'commit', '--allow-empty', '-m', 'side');
        git(checkout, 'checkout', '-');
      },
      () => git(checkout, 'branch', '-D', 'side'),
    ],
    [
      'a stash',
      () => {
        writeFileSync(join(checkout, '.gitignore'), 'node_modules\n.env\nother\n');
        git(checkout, 'stash');
      },
      () => git(checkout, 'stash', 'drop'),
    ],
    [
      'ignores: .env',
      () => writeFileSync(join(checkout, '.env'), 'A=1'),
      () => rmSync(join(checkout, '.env')),
    ],
    [
      'beside the checkout',
      () => writeFileSync(join(ticket, 'NOTE.md'), 'x'),
      () => rmSync(join(ticket, 'NOTE.md')),
    ],
    [
      'beside those of the Workers',
      () => mkdirSync(join(paths.ticket_folders, 'research')),
      () => rmSync(join(paths.ticket_folders, 'research'), { recursive: true }),
    ],
    [
      'its home',
      () => mkdirSync(join(paths.chief_home, 'artifacts'), { recursive: true }),
      () => rmSync(paths.chief_home, { recursive: true }),
    ],
    [
      // Its main checkout has everything on origin.
      'not pushed: ',
      () => {
        writeFileSync(join(checkout, '.git/info/exclude'), 'other\n');
        clone(other);
        git(other, 'commit', '--allow-empty', '-m', 'only here');
      },
      () => rmSync(other, { recursive: true }),
    ],
    [
      'without Git',
      () => renameSync(join(checkout, '.git'), join(home, 'git')),
      () => renameSync(join(home, 'git'), join(checkout, '.git')),
    ],
  ];
  for (const [reason, make, undo] of rows) {
    make();
    expect((await reasons()).join('\n'), reason).toContain(reason);
    undo();
    expect(await reasons(), `${reason} is gone`).toEqual([]);
  }
  // The notes of a deleted Manager hold nothing, but its code does.
  const code = join(paths.managers, 'm_gone', 'code/site');
  mkdirSync(join(code, '..'), { recursive: true });
  writeFileSync(join(paths.managers, 'm_gone', 'NOTES.md'), 'x');
  clone(code);
  expect(await reasons()).toEqual([]);
  writeFileSync(join(code, 'new.ts'), '');
  expect(await reasons()).toEqual(['changes that are not committed']);
  mkdirSync(join(paths.managers, 'm_lives'));
  writeFileSync(join(paths.managers, 'm_lives', 'NOTES.md'), 'x');
  expect(await reasons()).toHaveLength(2);
}

// Risk: Remove deletes the only copy of some work, or takes the home or a machine with open work.
/** The machine answers: Remove names what stops it, and then takes the machine off the list. */
async function check_remove() {
  const s = setup();
  const { database, machine_id } = s;
  const remove = async (id = machine_id) => (await s.removals.remove(id)).finished;
  await expect(remove(HOME_MACHINE_ID)).rejects.toThrow('cannot be removed');
  s.lease(Number.MAX_SAFE_INTEGER);
  const ticket = create(database);
  const move = (id: string) =>
    database.write((tx) => tx.run('UPDATE tickets SET machine_id=? WHERE id=?', [id, ticket.id]));
  move(machine_id);
  await expect(remove()).rejects.toThrow(`still has open work: ${ticket.title}`);
  move(HOME_MACHINE_ID);
  const path = `/data/tickets/${ticket.id}`;
  s.kept_work.mockResolvedValueOnce({
    items: [{ owner_id: ticket.id, path, reason: 'work that is not pushed' }],
    count: 1,
  });
  await remove();
  expect(s.removals.view(machine_id)!.check).toEqual({
    state: 'kept',
    kept: [{ title: ticket.title, path, reason: 'work that is not pushed' }],
    count: 1,
  });
  // Work that comes while the machine looks stops the removal too.
  s.kept_work.mockImplementationOnce(async () => {
    move(machine_id);
    return { items: [], count: 0 };
  });
  await remove();
  expect(s.removals.view(machine_id)!.check).toMatchObject({ state: 'stopped' });
  move(HOME_MACHINE_ID);
  expect(s.listed()).toContain('Studio Mac');
  await remove();
  expect(s.listed()).not.toContain('Studio Mac');
  expect(s.removals.view(machine_id)).toBeNull();
  // A done Ticket stays there for the history. Its next message needs a move, without a proof.
  move(machine_id);
  const services = { ...s, now: () => now, principal: OWNER };
  const owner = { kind: 'ticket' as const, id: ticket.id };
  expect(await move_work(services, { owner, machine_id: HOME_MACHINE_ID })).toMatchObject({
    moved: true,
    error: null,
  });
  expect(await move_work(services, { owner, machine_id })).toMatchObject({
    moved: false,
    error: 'Studio Mac was removed. Choose another machine.',
  });
  // The machine was removed while the old one proved its stop.
  expect(() =>
    database.write((tx) =>
      write_work_destination(
        tx,
        owner,
        read_work(tx, owner),
        machine_id,
        { published_branch: null, published_revision: null },
        now,
      ),
    ),
  ).toThrow('was removed');
  const unfinished = database.write((tx) => register_machine(tx, 'New Mac'));
  await remove(unfinished.machine_id);
  expect(s.listed()).not.toContain('New Mac');
}
