import { account_of_repository } from '../github/data.ts';
import { dirname } from 'node:path';
import { expect, test, vi } from 'vitest';
import { configure_conversation_start, worker_resolve } from '../runtime/conversation_start.ts';
import {
  createProject,
  readProject,
  projectsRevision,
  updateProject,
} from '../projects/data/index.ts';
import { create_chosen_projects, create_project_together } from '../github/projects.ts';
import {
  add_project_repository,
  remove_project_repository,
  update_project_repository,
} from '../projects/data/repositories.ts';
import { normalizeRepositoryUrl } from '../projects/logic/index.ts';
import { ConversationStartRequest } from '../conversation/contracts.ts';
import { ChangeSignal } from '../core/changes/index.ts';
import { MachinePresenceService } from '../executor/home_presence.ts';
import { SqliteCommandMailbox } from '../executor/home_mailbox.ts';
import { MachineRuns } from '../executor/home_runs.ts';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../execution_configuration.ts';
import { HELD_POLL_EVIDENCE_MS } from '../executor/configuration.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { TestClock } from '../core/clock.ts';
import { create_manager, update_manager } from '../managers/data.ts';
import { save as save_schedule, schedule } from '../schedules/data.ts';
import { schedule_clock } from '../schedules/clock.ts';
import { apply } from '../tickets/core/apply.ts';
import type { Ticket } from '../tickets/contracts.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { create, edit, fixture, fixture_path, now, start_step } from './ticket_fixture.ts';

const clock = new TestClock(new Date(now * 1000).toISOString());

test('Project stores repository_url and default_branch with branch-requires-url validation, renames refresh chart labels, and a Ticket keeps its Project or follows its Manager', () => {
  const database = fixture();
  expect(() =>
    database.write((tx) =>
      createProject(tx, { name: 'Bad', summary: '', default_branch: 'main' }, now),
    ),
  ).toThrow('default_branch requires repository_url');

  const created = database.write((tx) =>
    createProject(
      tx,
      {
        name: 'Tracked',
        summary: '',
        repository_url: 'https://github.com/khushal-jagota/panels.git',
        default_branch: 'staging',
      },
      now,
    ),
  );
  expect(created.repository_url).toBe('https://github.com/khushal-jagota/panels.git');
  expect(created.default_branch).toBe('staging');
  for (const name of ['headroom', 'panels']) {
    const repository_url = `https://github.com/khushal-jagota/${name}.git`;
    database.write((tx) => updateProject(tx, created.id, { repository_url }, now));
    const saved = database.read((sql) => readProject(sql, created.id));
    expect(saved.repository_url).toBe(repository_url);
  }

  const cleared = database.write((tx) =>
    updateProject(tx, created.id, { repository_url: null }, now + 1),
  );
  expect(cleared.repository_url).toBeNull();
  expect(cleared.default_branch).toBeNull();

  const chosen = [
    { full_name: 'Khushal-Jagota/Panels', default_branch: 'staging' },
    { full_name: 'acorn-books/shop', default_branch: 'main' },
    { full_name: 'mira/shop', default_branch: 'trunk' },
  ].map((repository) => ({ ...repository, account_id: 'one' }));
  database.write((tx) =>
    tx.run(
      "INSERT INTO connection_accounts(account_id,service,service_name,connector_service,auth_type,permission,state,created_at,updated_at) VALUES('one','github','GitHub','github','short_code','none','active',0,0)",
    ),
  );
  database.write((tx) =>
    updateProject(tx, created.id, { repository_url: 'git@github.com:khushal-jagota/panels' }, now),
  );
  const made = database.write((tx) => create_chosen_projects(tx, chosen, now));
  expect(made).toMatchObject([
    { name: 'shop', repository_url: 'https://github.com/acorn-books/shop.git' },
    {
      name: 'mira/shop',
      repository_url: 'https://github.com/mira/shop.git',
      default_branch: 'trunk',
    },
  ]);
  expect(database.write((tx) => create_chosen_projects(tx, chosen, now))).toEqual([]);

  expect(database.read((sql) => account_of_repository(sql, 'acorn-books/shop'))).toBe('one');

  expect(cleared).not.toHaveProperty('colour');
  const before = database.read(projectsRevision);
  database.write((tx) => updateProject(tx, created.id, { name: 'Renamed' }, now + 1));
  expect(database.read(projectsRevision)).not.toBe(before);

  database.write((tx) => {
    const { repository_url } = readProject(tx, created.id);
    updateProject(tx, 'project_vylo', { repository_url }, now);
    updateProject(
      tx,
      'project_other',
      { repository_url: 'https://github.com/example/other.git' },
      now,
    );
  });
  database.write((tx) =>
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','sample-primary',NULL)",
    ),
  );
  const holder = (title: string, project_id: string | null) =>
    database.write((tx) => create_manager(tx, { title, project_id, clock }).id);
  const garden = holder('Garden', 'project_vylo');
  const open = holder('Open', null);
  const other = holder('Other', 'project_other');
  const set = (id: string, project_id: string | null) =>
    database.write((tx) => update_manager(tx, id, { edits: { project_id }, clock }));
  const project = (ticket: { id: string }) =>
    database.read((sql) => read_ticket(sql, ticket.id).project_id);
  const started = (ticket: Ticket) => {
    start_step(database, ticket.id);
    return ticket;
  };
  const waits = create(database, { manager_id: garden });
  const runs = started(create(database, { manager_id: garden }));
  const named = create(database, { manager_id: open, project_id: created.id });
  const none = create(database, { manager_id: open });
  const bare = started(create(database, { manager_id: open }));
  const all = () => [waits, runs, named, none, bare].map(project);
  expect(all()).toEqual(['project_vylo', 'project_vylo', created.id, null, null]);
  expect(() => create(database, { manager_id: garden, project_id: created.id })).toThrow(
    'does not match manager',
  );
  expect(() => edit(database, named, { project_id: 'missing' })).toThrow('invalid project_id');

  // A Manager gets another project, then its first one.
  set(garden, 'project_other');
  set(open, 'project_other');
  expect(all()).toEqual(['project_other', 'project_vylo', created.id, 'project_other', null]);
  // A Ticket that kept its project still takes other edits.
  expect(edit(database, runs, { title: 'Runs on' }).project_id).toBe('project_vylo');

  // A scheduled Ticket is a new Ticket at each run.
  database.write((tx) =>
    save_schedule(
      tx,
      { kind: 'manager', id: garden },
      'Water',
      {
        zone: 'UTC',
        times: ['12:00'],
        daily: true,
        ticket: { title: 'Water the beds', worker_type: 'coding' },
      },
      now,
      false,
    ),
  );
  set(garden, null);
  set(open, null);
  expect(all()).toEqual(['project_other', 'project_vylo', created.id, 'project_other', null]);

  // A move between Managers follows the same rule.
  set(garden, 'project_vylo');
  schedule_clock.poll(database, new TestClock(new Date((now + 86400) * 1000).toISOString()));
  const run = database.read((sql) => schedule(sql, { kind: 'manager', id: garden }, 'Water'));
  expect(run).toMatchObject({ result: 'created' });
  expect(project({ id: run.last_ticket_id! })).toBe('project_vylo');
  const planted = create(database, { manager_id: garden });
  edit(database, planted, { manager: { kind: 'manager', id: open } });
  expect(project(planted)).toBe('project_vylo');
  const moved = create(database, { manager_id: garden });
  for (const ticket of [moved, runs, bare])
    edit(database, ticket, { manager: { kind: 'manager', id: other } });
  expect([moved, runs, bare].map(project)).toEqual(['project_other', 'project_vylo', null]);

  // An opener that never left started nothing. A start that was taken back can leave a checkout.
  const unsent = started(create(database, { manager_id: garden }));
  const checkout = create(database, { manager_id: garden });
  database.write((tx) => {
    apply(tx, 'opener_not_sent', read_ticket(tx, unsent.id).step_attempt!.attempt_id, now);
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at,machine_id) VALUES('taken_back','codex','/','full',?,?)",
      [now, HOME_MACHINE_ID],
    );
    const conversation = { conversation_id: 'taken_back', now };
    apply(tx, 'conversation_started', checkout.id, {
      ...conversation,
      backend: 'codex',
      model: 'sample-primary',
      reasoning_effort: null,
    });
    tx.run("INSERT INTO ticket_workspace_conversations VALUES('taken_back',?,?,'folder')", [
      checkout.id,
      HOME_MACHINE_ID,
    ]);
    apply(tx, 'conversation_start_removed', checkout.id, conversation);
  });
  set(garden, 'project_other');
  expect([unsent, checkout].map(project)).toEqual(['project_other', 'project_vylo']);

  // By hand, a started Ticket changes only to a project with the same repository.
  for (const ticket of [runs, bare])
    edit(database, ticket, { manager: { kind: 'manager', id: open } });
  expect(() => edit(database, runs, { project_id: 'project_other' })).toThrow('same repository');
  expect(edit(database, runs, { project_id: created.id }).project_id).toBe(created.id);
  expect(edit(database, named, { project_id: null }).project_id).toBe(null);
  // The Manager has a project again, so its Tickets cannot name another one.
  expect(() => edit(database, waits, { project_id: null })).toThrow('does not match manager');
});

test('A Project holds several repositories, one of them its main one, each with a folder name of its own', () => {
  const database = fixture();
  const chosen = ['shop-app', 'shop-server'].map((name) => ({
    full_name: `acme/${name}`,
    default_branch: 'main',
  }));
  const { id } = database.write((tx) => create_project_together(tx, 'Shop', chosen, now));
  const add = (repository_url: string) =>
    database.write((tx) =>
      add_project_repository(tx, id, { repository_url, ticket_use: 'when_needed' }, now),
    );
  // Another owner, another form of an address, and a name that the Ticket folder uses itself.
  add('https://github.com/mira/Shop-App');
  add('https://example.com/tools/logs.git/');
  expect(() => add('git@github.com:ACME/shop-server')).toThrow('has this repository already');
  // Each form of GitHub is saved as HTTPS without a login, because only that uses the connection.
  for (const form of [
    'git@GitHub.com:acme/ssh',
    'github.com:acme/ssh.git',
    'ssh://git@github.com:22/acme/ssh',
    'ssh://git@ssh.github.com:443/acme/ssh.git',
    'https://mira@github.com/acme/ssh',
    'https://mira:invented@github.com/acme/ssh.git',
  ])
    expect(normalizeRepositoryUrl(form)).toBe('https://github.com/acme/ssh.git');
  for (const other of [
    'git@github.com.example.com:acme/ssh',
    'git@github-work:acme/ssh.git',
    'https://notgithub.com/acme/ssh',
    'https://git.example/github.com/acme/ssh',
  ])
    expect(normalizeRepositoryUrl(other)).toBe(other);
  // Each agent reads the address, so it must not hold a login. A name alone is no secret.
  expect(() => add('https://sam:invented@git.example/shop.git')).toThrow('a password or a token');
  // An address from before this check stays, also when it comes back with another change.
  const old = 'https://sam:invented@git.example/old.git';
  const kept = database.write((tx) => {
    const { repository_url, default_branch } = readProject(tx, id);
    tx.run(
      "UPDATE project_repositories SET repository_url=? WHERE project_id=? AND ticket_use='main'",
      [old, id],
    );
    const saved = updateProject(tx, id, { repository_url: old, default_branch: 'main' }, now);
    updateProject(tx, id, { repository_url, default_branch }, now);
    return saved.repository_url;
  });
  expect(kept).toBe(old);
  const read = () => database.read((sql) => readProject(sql, id));
  const shape = () => read().repositories.map(({ name, ticket_use }) => [name, ticket_use]);
  expect(shape()).toEqual([
    ['shop-app', 'main'],
    ['shop-server', 'every_ticket'],
    ['Shop-App-2', 'when_needed'],
    ['logs-2', 'when_needed'],
  ]);
  expect(read()).toMatchObject({
    repository_url: 'https://github.com/acme/shop-app.git',
    default_branch: 'main',
  });
  // The list from GitHub knows the ones that are not the main one too.
  expect(database.write((tx) => create_chosen_projects(tx, chosen, now))).toEqual([]);

  const [main, server] = read().repositories;
  expect(() =>
    database.write((tx) =>
      update_project_repository(tx, id, main!.id, { ticket_use: 'when_needed' }),
    ),
  ).toThrow('in every Ticket');
  expect(() =>
    database.write((tx) => updateProject(tx, id, { repository_url: null }, now)),
  ).toThrow('Remove the other repositories');
  database.write((tx) => {
    update_project_repository(tx, id, server!.id, { ticket_use: 'when_needed' });
    updateProject(tx, id, { repository_url: 'https://github.com/acme/shop-web.git' }, now);
    remove_project_repository(tx, id, server!.id, now);
  });
  expect(shape()).toEqual([
    ['shop-web', 'main'],
    ['Shop-App-2', 'when_needed'],
    ['logs-2', 'when_needed'],
  ]);
});

test('MachineRuns populates StartRun.workspace_repository from the own Project of a Ticket', async () => {
  const database = fixture();
  const db_path = fixture_path(database);
  configure_conversation_start(database, { db_path, workspace_root: dirname(db_path) });
  const project = database.write((tx) =>
    createProject(
      tx,
      {
        name: 'RemoteRepo',
        summary: '',
        repository_url: 'https://github.com/khushal-jagota/Wren.git',
        default_branch: 'main',
      },
      now,
    ),
  );
  const manager_id = database.write((tx) => {
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','sample-primary',NULL)",
    );
    return create_manager(tx, { title: 'Manager', project_id: null, clock }).id;
  });
  expect(database.read((sql) => readProject(sql, project.id)).repository_url).toBe(
    'https://github.com/khushal-jagota/Wren.git',
  );

  const before_write = vi.fn();
  let late_ms = 0;
  const mailbox = new SqliteCommandMailbox(
    {
      ...database,
      write(work, options) {
        before_write();
        return database.write(work, options);
      },
    },
    { machine_id: ORIGINAL_MAC_MACHINE_ID, clock: () => Date.now() + late_ms },
  );
  const presence = new MachinePresenceService(database, mailbox, {
    changes: new ChangeSignal(),
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    application_revision: 'synthetic',
  });
  const runs = new MachineRuns(database, presence, mailbox);
  const incarnation = '11111111-1111-4111-8111-111111111111';
  const lease = {
    identity: {
      protocol_version: PROTOCOL_VERSION,
      application_revision: 'synthetic',
      spool_format_version: SPOOL_FORMAT_VERSION,
      executor_incarnation: incarnation,
      connection_generation: 1,
    },
    process_id: 123,
    mac_wall_clock_ms: Date.now(),
    queue_depth: 0,
    oldest_item_age_ms: null,
    waiting_conversations: [],
    waiting_conversations_truncated: false,
    working_turns: [],
    admission_stopped: false,
    cleanup_uncertainties: [],
    driver_kinds: ['codex'],
  };
  await presence.accept_lease(lease);
  try {
    const identity = presence.current_identity()!;
    const local = mailbox.poll(identity, 0, 2, { local: true });
    const joined = mailbox.poll(identity, 0, 0.05);
    await new Promise<void>((resolve) => setImmediate(resolve));
    mailbox.warm_repository(project.repository_url!);
    expect(await local).toEqual({ commands: [], warm_repository: project.repository_url });
    expect(await joined).toEqual({ commands: [] });
    // Risk: idle polls take the write lock again.
    expect(before_write).not.toHaveBeenCalled();
    // A poll repeats a command until its result arrives, so two polls at once carry the same one.
    // The machine's journal then runs it one time.
    const both = [mailbox.poll(identity, 0, 2), mailbox.poll(identity, 0, 2)];
    const placed = await mailbox.put_work_move_request({ owner_kind: 'manager', owner_id: 'm_x' });
    for (const reply of await Promise.all(both)) expect(reply.commands).toEqual([placed]);
    await mailbox.record_results(identity, {
      outcomes: [{ command_id: placed.command_id, work_move_result: { proof: null, error: 'x' } }],
    });
    expect(await mailbox.poll(identity, 0, 0)).toEqual({ commands: [] });
    // Risk: a poll held for a machine that went away takes work that then reaches nobody.
    const dead = mailbox.poll(identity, 0, 2);
    late_ms = HELD_POLL_EVIDENCE_MS + 1;
    const kept = await mailbox.put_work_move_request({ owner_kind: 'manager', owner_id: 'm_y' });
    expect(await dead).toEqual({ commands: [] });
    late_ms = 0;
    expect(
      database.read((sql) =>
        sql.get('SELECT state FROM executor_commands WHERE command_id=?', [kept.command_id]),
      ),
    ).toEqual({ state: 'waiting' });
    // The next poll of a machine that is there gets it.
    expect(await mailbox.poll(identity, 0, 0)).toEqual({ commands: [kept] });
    await mailbox.record_results(identity, {
      outcomes: [{ command_id: kept.command_id, work_move_result: { proof: null, error: 'x' } }],
    });
    const retired = mailbox.poll(identity, 0, 2, { local: true });
    await new Promise<void>((resolve) => setImmediate(resolve));
    await presence.accept_lease({
      ...lease,
      identity: { ...identity, executor_incarnation: '22222222-2222-4222-8222-222222222222' },
    });
    mailbox.warm_repository(project.repository_url!);
    await expect(retired).rejects.toThrow('not the current one');
    const ticket = create(database, {
      machine_id: ORIGINAL_MAC_MACHINE_ID,
      manager_id,
      project_id: project.id,
      starting_branch: 'feature/shared',
    });
    const values = worker_resolve(database, ticket);
    const start = new ConversationStartRequest({
      account_id: values.account_id,
      conversation_id: 'conv_remote_repo',
      backend_key: values.backend_key,
      model: values.model,
      reasoning_effort: values.reasoning_effort,
      role_materials: values.role_materials,
      workspace_folder: values.workspace_folder,
      workspace_path_policy: values.workspace_path_policy,
      access: values.access,
    });
    database.write((tx) => {
      tx.run(
        "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,workspace_path_policy,access,created_at) VALUES('conv_remote_repo','codex','model','/','executor_default','full',?)",
        [now],
      );
      tx.run('UPDATE tickets SET conversation_id=? WHERE id=?', ['conv_remote_repo', ticket.id]);
    });

    const child = runs.create({
      resolved_start: {
        conversation_id: start.conversation_id,
        backend_key: start.backend_key!,
        model: start.model,
        reasoning_effort: start.reasoning_effort,
        role_materials: start.role_materials,
        workspace_folder: start.workspace_folder!,
        workspace_path_policy: start.workspace_path_policy,
        access: start.access!,
        dangerous_mode: false,
      },
      event_sink: { async report() {} },
      message_files: null as never,
    });
    await child.start(
      {
        conversation_id: start.conversation_id,
        backend_key: start.backend_key!,
        model: start.model,
        reasoning_effort: start.reasoning_effort,
        role_materials: start.role_materials,
        workspace_folder: start.workspace_folder!,
        workspace_path_policy: start.workspace_path_policy,
        access: start.access!,
        dangerous_mode: false,
      },
      { vendor_session_cursor: null },
    );
    const command = database.read((sql) =>
      sql.get<{ command_json: string }>(
        "SELECT command_json FROM executor_commands WHERE conversation_id='conv_remote_repo' AND operation='start'",
      ),
    );
    expect(command).toBeDefined();
    const parsed = JSON.parse(command!.command_json) as {
      child_command: {
        arguments: {
          workspace_repository?: { repository_url: string | null; default_branch: string | null };
        };
      };
    };
    expect(parsed.child_command.arguments.workspace_repository).toEqual({
      repository_url: 'https://github.com/khushal-jagota/Wren.git',
      default_branch: 'main',
      starting_branch: 'feature/shared',
      published_branch: null,
      published_revision: null,
    });
  } finally {
    const deadline = performance.now() / 1000 + 2;
    await runs.stop({ deadline });
    await presence.stop({ deadline });
    await mailbox.stop({ deadline });
  }
});
