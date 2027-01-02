import { FIRST_PERSON } from '../core/authority/person.ts';
import { record_commands, workflow_commands } from '../command_approvals/data.ts';
import { registerArea } from '../core/authority/register.ts';
import { IN_PROCESS_REQUEST_CONTEXT } from '../core/authority/identity.ts';
/** Gap: work relocation spans cleanup proof, identity, workflow gates and the actual prompt.
 * The existing SQLite fixture and in-memory conversation host prove this without a browser.
 */
import { dirname } from 'node:path';
import { expect, test, vi } from 'vitest';
import Fastify from 'fastify';
import {
  fixture,
  advance,
  edit,
  fixture_path,
  create,
  read,
  propose,
  manager,
  now,
} from '../tests/ticket_fixture.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import {
  configure_conversation_start,
  worker_resolve,
  start_ticket_conversation,
  start_agent_conversation,
  read_agent_conversation,
  reset_agent_conversation,
  agent_resolve,
  manager_resolve,
} from '../runtime/conversation_start.ts';
import { seed_machine_lease } from '../machines/fixture.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { delete_manager_rows, read_manager } from '../managers/data.ts';
import { record_command_run, unowned_command_runs } from '../command_runs/home.ts';
import { open_step_tickets } from '../needs/data.ts';
import { start_ready_command_step } from '../runtime/command_step_start.ts';
import {
  issue_launch_token,
  authenticate_launch_token,
  canonical_principal,
} from '../agent_identity/data.ts';
import { add_account } from '../agent_accounts/index.ts';
import { seed_card } from '../conversation/account_readings/fixture.ts';
import { keep_card } from '../conversation/account_readings/index.ts';
import { read_machine } from '../machines/data.ts';
import { move_work } from './service.ts';
import { agent_machine_id } from '../machines/conversation_machine.ts';
import { work_move_status, unfinished_work } from './data.ts';
import { awaited_home_request, write_awaited_home, type AwaitedHome } from './homes_data.ts';
import {
  recipient_lifecycle,
  require_recipient_available,
} from '../message_delivery/data/lifecycles.ts';
import { routes } from './routes.ts';
import {
  _unlink_give_back_the_claim_and_write_configuration,
  restart_worker,
} from '../tickets/worker_restart.ts';
import type { WorkMoveProof, WorkMoveSource } from './contracts.ts';
import { apply } from '../tickets/core/apply.ts';
import { awaited_ticket_files } from '../tickets/data/index.ts';
import { insert_cloud_computer } from '../cloud/data.ts';
import { moved_files_request } from '../ticket_workspaces/moved_files.ts';
import { PromptDeliveryRefused, PromptDeliveryStarted } from '../conversation/contracts.ts';
import {
  message_content_from_stored,
  text_message_content,
} from '../conversation/message_content.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { accept_message, require_message_target_of } from '../message_delivery/data/messages.ts';
import { OWNER, CHIEF, PlannerError } from '../core/contracts.ts';
import { loadConfig } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import type { HomeExecutorRegistry } from '../executor/registry.ts';
import { saved_keys_at } from '../testing/saved_keys.ts';

function setup() {
  const database = fixture();
  configure_conversation_start(database, {
    db_path: fixture_path(database),
    workspace_root: dirname(fixture_path(database)),
  });
  database.write((tx) => seed_machine_lease(tx, ORIGINAL_MAC_MACHINE_ID));
  const system = new InMemoryConversationSystem();
  const home_move = {
    prepare: vi.fn(async () => {}),
    finish: vi.fn(async (): Promise<{ home: AwaitedHome | null; note: string }> => ({
      home: null,
      note: 'No home came.',
    })),
    end: vi.fn(async () => {}),
  };
  const registry = {
    work_move_files_sent: vi.fn(async () => {}),
    work_move_source: vi.fn(async (): Promise<WorkMoveSource> => ({
      published_branch: 'ticket/published-work',
      published_revision: 'a'.repeat(40),
    })),
    begin_home_move: vi.fn(() => home_move),
  };
  return { home_move, database, system, registry, now: () => now, principal: OWNER };
}

test('Ticket move preserves its parked proposal and pause, revokes old authority, and sends the record to a fresh destination conversation', async () => {
  const services = setup();
  const { database, system, registry } = services;
  let ticket = create(database);
  ticket = propose(database, ticket, 'Proposal that must remain parked');
  database.write((tx) => tx.run('UPDATE tickets SET is_backlogged=1 WHERE id=?', [ticket.id]));
  ticket = read(database, ticket.id);
  const old = await start_ticket_conversation(
    system,
    database,
    ticket,
    worker_resolve(database, ticket),
    { conversation_id: 'conv_source', now },
  );
  const token = issue_launch_token(database, old.conversation_id);
  const kill = vi.spyOn(system, 'kill');
  registry.work_move_source.mockImplementation(async () => {
    expect(kill).toHaveBeenCalledWith(old.conversation_id, {
      reason: 'work_moved',
      principal: OWNER,
    });
    expect(read(database, ticket.id).conversation_id).toBe(old.conversation_id);
    return { published_branch: 'ticket/published-work', published_revision: 'a'.repeat(40) };
  });
  const before = read(database, ticket.id);
  const result = await move_work(services, {
    owner: { kind: 'ticket', id: ticket.id },
    machine_id: ORIGINAL_MAC_MACHINE_ID,
  });
  expect(result).toMatchObject({ moved: true, error: null });
  const after = read(database, ticket.id);
  expect(after).toMatchObject({
    stage: before.stage,
    ceiling: before.ceiling,
    ceiling_holder: before.ceiling_holder,
    manager_id: before.manager_id,
    is_backlogged: true,
    pending_proposal: before.pending_proposal,
    field_values: before.field_values,
    machine_id: ORIGINAL_MAC_MACHINE_ID,
  });
  expect(after.conversation_id).not.toBe(old.conversation_id);
  expect(database.read((sql) => authenticate_launch_token(sql, token))).toBeNull();
  expect(database.read((sql) => canonical_principal(sql, old.conversation_id))).toBeNull();
  const prompts = system
    .observations(after.conversation_id!)
    .map((observation) => observation.text)
    .filter(Boolean)
    .join('\n');
  expect(prompts).toContain('Proposal that must remain parked');
  expect(prompts).toContain('Wait for the next authorized Worker step');
  expect(
    database.read((sql) =>
      sql.get('SELECT published_branch,published_revision FROM tickets WHERE id=?', [ticket.id]),
    ),
  ).toEqual({ published_branch: 'ticket/published-work', published_revision: 'a'.repeat(40) });
});

test('source unavailability, unproven cleanup and unpublished work never change the destination or unlink the source', async () => {
  const services = setup();
  const { database, system, registry } = services;
  const ticket = create(database);
  await start_ticket_conversation(system, database, ticket, worker_resolve(database, ticket), {
    conversation_id: 'conv_source',
    now,
  });
  const kill = vi.spyOn(system, 'kill');
  database.write((tx) =>
    tx.run(
      "UPDATE machine_presence SET identity_json=json_set(identity_json,'$.supports_work_moves',json('false')) WHERE machine_id=?",
      [ORIGINAL_MAC_MACHINE_ID],
    ),
  );
  expect(
    await move_work(services, {
      owner: { kind: 'ticket', id: ticket.id },
      machine_id: ORIGINAL_MAC_MACHINE_ID,
    }),
  ).toMatchObject({
    moved: false,
    error: 'Update source and destination machine code before a move.',
  });
  expect(kill).not.toHaveBeenCalled();
  expect(registry.work_move_source).not.toHaveBeenCalled();
  database.write((tx) =>
    tx.run(
      "UPDATE machine_presence SET identity_json=json_set(identity_json,'$.supports_work_moves',json('true')) WHERE machine_id=?",
      [ORIGINAL_MAC_MACHINE_ID],
    ),
  );
  database.write((tx) =>
    tx.run('UPDATE machine_presence SET last_lease_at_ms=0 WHERE machine_id=?', [HOME_MACHINE_ID]),
  );
  expect(
    await move_work(services, {
      owner: { kind: 'ticket', id: ticket.id },
      machine_id: ORIGINAL_MAC_MACHINE_ID,
    }),
  ).toMatchObject({ moved: false, error: expect.any(String) });
  expect(registry.work_move_source).not.toHaveBeenCalled();
  database.write((tx) =>
    tx.run('UPDATE machine_presence SET last_lease_at_ms=? WHERE machine_id=?', [
      Number.MAX_SAFE_INTEGER,
      HOME_MACHINE_ID,
    ]),
  );
  const brings = (value: boolean) =>
    database.write((tx) =>
      tx.run(
        "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.brings_ticket_files',json(?)) WHERE machine_id=?",
        [String(value), ORIGINAL_MAC_MACHINE_ID],
      ),
    );
  // Older machine code there would start a Worker without the Ticket's files.
  brings(false);
  expect(
    await move_work(services, {
      owner: { kind: 'ticket', id: ticket.id },
      machine_id: ORIGINAL_MAC_MACHINE_ID,
    }),
  ).toMatchObject({ moved: false, error: expect.stringContaining('Update the destination') });
  expect(kill).not.toHaveBeenCalled();
  brings(true);
  // A start there would fail only after the Worker left its machine.
  const program = ticket.employee_backend;
  const account_id = database.write((tx) => {
    const added = add_account(tx, { program, name: 'Work', now }).account_id;
    tx.run('UPDATE tickets SET employee_account_id=? WHERE id=?', [added, ticket.id]);
    return added;
  });
  const { name } = database.read((sql) => read_machine(sql, ORIGINAL_MAC_MACHINE_ID));
  const refusal = async () =>
    (
      await move_work(services, {
        owner: { kind: 'ticket', id: ticket.id },
        machine_id: ORIGINAL_MAC_MACHINE_ID,
      })
    ).error;
  expect(await refusal()).toBe(`Update Regular Staff on ${name} first.`);
  database.write((tx) =>
    tx.run(
      "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.agent_accounts',json('true')) WHERE machine_id=?",
      [ORIGINAL_MAC_MACHINE_ID],
    ),
  );
  const not_signed_in = `The account "Work" is not signed in on ${name}.`;
  expect(await refusal()).toBe(not_signed_in);
  // A machine without the login gives no answer. The failed read is not a card.
  const key = { machine_id: ORIGINAL_MAC_MACHINE_ID, backend_key: program, account_id };
  database.write((tx) => keep_card(tx, key, { reason: 'No answer.', failed_at: new Date() }));
  expect(await refusal()).toBe(not_signed_in);
  const card = (identity?: { status: 'unauthenticated' }) =>
    database.write((tx) =>
      seed_card(
        tx,
        ORIGINAL_MAC_MACHINE_ID,
        program,
        { identity, available_models: [] },
        undefined,
        account_id,
      ),
    );
  card({ status: 'unauthenticated' });
  expect(await refusal()).toBe(not_signed_in);
  expect(registry.work_move_files_sent).not.toHaveBeenCalled();
  // Some programs never say who is signed in. Their card has no word about the login.
  card();
  // Files that do not go refuse the move before the stop. The Worker runs on and takes messages.
  registry.work_move_files_sent.mockRejectedValueOnce(new Error('a.txt waits'));
  expect(
    await move_work(services, {
      owner: { kind: 'ticket', id: ticket.id },
      machine_id: ORIGINAL_MAC_MACHINE_ID,
    }),
  ).toMatchObject({ moved: false, error: 'a.txt waits' });
  expect(registry.work_move_files_sent).toHaveBeenCalledExactlyOnceWith(HOME_MACHINE_ID, ticket.id);
  database.write((tx) =>
    tx.run('UPDATE tickets SET employee_account_id=NULL WHERE id=?', [ticket.id]),
  );
  expect(await refusal()).toBe('Choose an account before moving this work.');
  expect(registry.work_move_files_sent).toHaveBeenCalledTimes(1);
  database.write((tx) =>
    tx.run('UPDATE tickets SET employee_account_id=? WHERE id=?', [program, ticket.id]),
  );
  expect(kill).not.toHaveBeenCalled();
  expect(read(database, ticket.id).conversation_id).toBe('conv_source');
  database.read((sql) => require_recipient_available(sql, { kind: 'ticket', id: ticket.id }));
  // Two messages wait. The one with a file must have it in each new conversation.
  const files = new ConversationMessageFiles(fixture_path(database));
  const { stored_file_id } = await files.keep('conv_source', Buffer.from('a plan'), {
    media_type: 'text/plain',
  });
  const recipient = { kind: 'ticket' as const, id: ticket.id };
  database.write((tx) => {
    for (const [sender_message_id, content] of [
      ['words', [{ piece: 'text', text: 'Read this' }]],
      [
        'with-file',
        [
          { piece: 'text', text: 'Use the plan' },
          {
            piece: 'file',
            stored_file_id,
            media_type: 'text/plain',
            file_name: 'plan.txt',
            byte_count: 6,
          },
        ],
      ],
    ] as const)
      accept_message(tx, 'conv_source', {
        content: message_content_from_stored({ content }),
        sender_label: 'You',
        sender: OWNER,
        recipient,
        sender_message_id,
        owner_read_through_sequence: 7,
        recovery_references: [],
        selection_change: null,
      } as never);
  });
  const waiting = () =>
    database.read((sql) =>
      sql.all<{ message_id: string; conversation_id: string; payload: string }>(
        "SELECT message_id,conversation_id,payload FROM messages WHERE state='waiting' ORDER BY queue_order",
      ),
    );
  const expect_waiting_in = async (conversation_id: string) => {
    expect(waiting().map((row) => [row.message_id, row.conversation_id])).toEqual([
      ['words', conversation_id],
      ['with-file', conversation_id],
    ]);
    expect(String(await files.read(conversation_id, stored_file_id))).toBe('a plan');
    expect(await files.media_type_of(conversation_id, stored_file_id)).toBe('text/plain');
  };
  kill.mockRejectedValueOnce(new Error('cleanup remains unknown'));
  expect(
    await move_work(services, {
      owner: { kind: 'ticket', id: ticket.id },
      machine_id: ORIGINAL_MAC_MACHINE_ID,
    }),
  ).toMatchObject({ moved: false, error: 'cleanup remains unknown' });
  // Nobody proved this stop, so the Worker takes no message until a later move proves one.
  expect(() =>
    database.read((sql) => require_recipient_available(sql, { kind: 'ticket', id: ticket.id })),
  ).toThrow('unfinished');
  expect(registry.work_move_source).not.toHaveBeenCalled();
  kill.mockRestore();
  registry.work_move_source.mockRejectedValueOnce(new Error('unpushed work'));
  expect(
    await move_work(services, {
      owner: { kind: 'ticket', id: ticket.id },
      machine_id: ORIGINAL_MAC_MACHINE_ID,
    }),
  ).toMatchObject({
    moved: false,
    error: expect.stringMatching(/^unpushed work\. The agent stopped/),
  });
  expect(read(database, ticket.id)).toMatchObject({
    machine_id: HOME_MACHINE_ID,
    conversation_id: 'conv_source',
  });
  await expect_waiting_in('conv_source');
  const target = { kind: 'ticket' as const, id: ticket.id };
  // The stop was proven, so the Worker takes messages where it is.
  expect(() => database.read((sql) => require_recipient_available(sql, target))).not.toThrow();
  registry.work_move_source.mockResolvedValueOnce({
    published_branch: null,
    published_revision: null,
    files_refused: ['artifacts/large.bin'],
    files_refused_count: 41,
    files_unsent: ['artifacts/private'],
    checkout_note: 'Branch old is no longer on origin.',
  });
  const move = () => move_work(services, { owner: target, machine_id: ORIGINAL_MAC_MACHINE_ID });
  // The person and the new Worker hear the name of a file that stays behind.
  const note = expect.stringMatching(
    /no longer on origin.*"artifacts\/large\.bin" and 40 more.*"artifacts\/private"/,
  );
  vi.spyOn(system, 'send').mockResolvedValueOnce(
    new PromptDeliveryRefused({ refusal_reason: 'backend_start_failed' } as never),
  );
  expect(await move()).toMatchObject({ moved: true, error: expect.any(String), note });
  // The note waits for the first Worker that starts, also when this start fails.
  expect(database.read((sql) => awaited_ticket_files(sql, ticket.id))).toEqual({
    move_id: expect.any(String),
    move_note: expect.stringMatching(/no longer on origin.*and 40 more(?!.*private)/),
  });
  // Nobody read that note. A move away and back keeps it beside the new words, and a home that has
  // a published commit never says that no branch is known.
  for (const machine_id of [HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID]) {
    registry.work_move_source.mockResolvedValueOnce({
      published_branch: null,
      published_revision: null,
      home_start: { branch: 'ticket/known', revision: 'b'.repeat(40) },
    });
    expect(await move_work(services, { owner: target, machine_id })).toMatchObject({ moved: true });
  }
  // They went through three conversations. A place in an old chat means nothing in a new one.
  await expect_waiting_in(read(database, ticket.id).conversation_id!);
  expect(waiting().map((row) => JSON.parse(row.payload).owner_read_through_sequence)).toEqual([
    null,
    null,
  ]);
  const { move_note } = database.read((sql) => awaited_ticket_files(sql, ticket.id))!;
  expect(move_note).toMatch(/no longer on origin.*and 40 more[^]*branch ticket\/known at commit b/);
  expect(move_note!.match(/ticket\/known/g)).toHaveLength(1);
  expect(move_note).not.toContain('knows no branch');
  // Until the files arrive, a second move to the same machine starts the same conversation again.
  const { conversation_id } = read(database, ticket.id);
  registry.work_move_source.mockClear();
  const send = vi.spyOn(system, 'send');
  send.mockClear();
  expect(await move()).toMatchObject({ moved: true, error: null });
  expect(send.mock.calls.map(([id]) => id)).toEqual([conversation_id]);
  expect(read(database, ticket.id).conversation_id).toBe(conversation_id);
  database.write((tx) => apply(tx, 'files_arrived', ticket.id, { now }));
  // The same holds while messages wait for the first prompt of their new agent.
  expect(await move()).toMatchObject({ moved: true, error: null });
  database.write((tx) => tx.run("UPDATE messages SET state='delivered'"));
  expect(await move()).toMatchObject({ moved: false, error: null });
  expect(registry.work_move_source).not.toHaveBeenCalled();
  // A cloud computer that never started gives no answer, and it has nothing to lose.
  const cloud_id = database.write((tx) => {
    const id = insert_cloud_computer(tx, null, 0);
    tx.run('UPDATE tickets SET machine_id=? WHERE id=?', [id, ticket.id]);
    return id;
  });
  expect(
    await restart_worker(system, database, OWNER, ticket.id, { now: () => now }),
  ).toMatchObject({ step_queued: true });
  // It joins during the move, so it can hold work now.
  const joins = (phase: string) => {
    if (phase === 'recording') database.write((tx) => seed_machine_lease(tx, cloud_id));
  };
  expect(
    await move_work(services, { owner: target, machine_id: ORIGINAL_MAC_MACHINE_ID }, joins),
  ).toMatchObject({ moved: false, error: expect.stringContaining('started a moment ago') });
  expect(read(database, ticket.id).machine_id).toBe(cloud_id);
  database.write((tx) => tx.run('DELETE FROM machine_presence WHERE machine_id=?', [cloud_id]));
  expect(await move()).toMatchObject({ moved: true, error: null });
  expect(read(database, ticket.id).machine_id).toBe(ORIGINAL_MAC_MACHINE_ID);
  expect(database.read((sql) => awaited_ticket_files(sql, ticket.id))?.move_note).toContain(
    'never started, so nothing was done there',
  );
  expect(registry.work_move_source).not.toHaveBeenCalled();
  expect(database.read((sql) => recipient_lifecycle(sql, target))).toMatchObject({ retiring: 0 });
  expect(() => database.read((sql) => require_recipient_available(sql, target))).not.toThrow();
});

// Risk: a command changes the checkout while the move proves what the checkout holds, because the
// run did not stop or because the step that is due again starts on the old machine.
test('a move during a command run stops the run before the proof, and no run starts until it ends', async () => {
  const services = setup();
  const { database, system, registry } = services;
  const { id } = create(database);
  database.write((tx) =>
    tx.run(
      "UPDATE tickets SET workflow_json=(SELECT json_set(workflow_json,'$.stages['||key||'].ownership_mode','command'," +
        "'$.stages['||key||'].command',json(?)) FROM json_each(workflow_json,'$.stages') WHERE json_extract(value,'$.id')=tickets.stage) WHERE id=?",
      [
        JSON.stringify({
          text: 'npm test',
          time_limit_seconds: 60,
          safe_to_rerun: false,
          secret_names: [],
        }),
        id,
      ],
    ),
  );
  const ticket = read(database, id);
  database.write((tx) =>
    record_commands(
      tx,
      { kind: 'ticket_command', owner_id: id },
      workflow_commands(ticket.workflow.stages),
      { author: OWNER, now, before: [] },
    ),
  );
  const send_command_run = vi.fn(async () => {});
  const start = () =>
    start_ready_command_step(id, {
      connect_database: () => database,
      conversation_system: system,
      now: () => now,
      command_runs: { send_command_run, stop_command_run: async () => {} },
    });
  registry.work_move_source.mockImplementation(async () => {
    expect(await start()).toBe(false);
    return { published_branch: 'ticket/published-work', published_revision: 'a'.repeat(40) };
  });
  const attempt_id = String(ticket.step_attempt!.attempt_id);
  database.write((tx) =>
    record_command_run(
      tx,
      {
        attempt_id,
        ticket_id: ticket.id,
        command_text: 'npm test',
        time_limit_seconds: 60,
        context: {},
        workspace_repository: null,
      },
      HOME_MACHINE_ID,
      'run-command',
      1,
    ),
  );
  const move = move_work(services, {
    owner: { kind: 'ticket', id: ticket.id },
    machine_id: ORIGINAL_MAC_MACHINE_ID,
  });
  // The run lost its attempt, which is what the mover stops it for.
  await vi.waitFor(() =>
    expect(database.read(unowned_command_runs).map((run) => run.attempt_id)).toEqual([attempt_id]),
  );
  expect(registry.work_move_source).not.toHaveBeenCalled();
  database.write((tx) => tx.run('UPDATE command_runs SET ended_at_ms=2'));
  expect(await move).toMatchObject({ moved: true, error: null });
  expect(read(database, ticket.id)).toMatchObject({
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    step_attempt: { state: 'queued' },
  });
  expect(send_command_run).not.toHaveBeenCalled();
  // Risk: a machine that takes no run is asked again without a pause.
  send_command_run.mockRejectedValueOnce(new Error('No machine took the run.'));
  expect(await start()).toBe(false);
  const due = (seconds: number) => database.read((sql) => open_step_tickets(sql, now + seconds));
  expect(due(4), 'before the wait ends').not.toContain(id);
  expect(due(5), 'after the wait').toContain(id);
  expect(await start()).toBe(true);
  // Risk: the command writes its results before the moved Ticket's files are there.
  expect(send_command_run).toHaveBeenLastCalledWith(
    ORIGINAL_MAC_MACHINE_ID,
    expect.objectContaining({ bring_ticket_files: true }),
    expect.anything(),
  );
  // The Worker start of this move names the same move, and a later move has another name.
  const worker_request = database.read((sql) => moved_files_request(sql, id));
  const { move_id } = (send_command_run.mock.lastCall as unknown[])[1] as { move_id: string };
  expect(worker_request).toEqual({ bring_ticket_files: true, move_id });
  database.write((tx) =>
    apply(tx, 'move', id, {
      machine_id: ORIGINAL_MAC_MACHINE_ID,
      proof: { published_branch: null, published_revision: null },
      now,
    }),
  );
  expect(database.read((sql) => moved_files_request(sql, id)).move_id).not.toBe(move_id);
  // A move that fails keeps a command stage closed, or the stopped command starts there again. The
  // messages of its Worker wait too, and go out after a person runs the command again.
  await start_ticket_conversation(
    system,
    database,
    ticket,
    worker_resolve(database, read(database, id)),
    {
      conversation_id: 'conv_worker',
      now,
    },
  );
  const target = { kind: 'ticket' as const, id };
  database.write((tx) => {
    tx.run('UPDATE command_runs SET ended_at_ms=2 WHERE ended_at_ms IS NULL');
    accept_message(tx, 'conv_worker', {
      content: text_message_content('Read this'),
      sender_label: 'You',
      sender: OWNER,
      recipient: target,
      sender_message_id: 'waits',
      owner_read_through_sequence: null,
      recovery_references: [],
      selection_change: null,
    } as never);
  });
  const usable = () =>
    database.read((sql) => require_message_target_of(sql, 'conv_worker', 'waits'));
  registry.work_move_source.mockImplementation(async () => {
    throw new Error('unpushed work');
  });
  expect(await move_work(services, { owner: target, machine_id: HOME_MACHINE_ID })).toMatchObject({
    moved: false,
    error: 'unpushed work',
  });
  expect(await start()).toBe(false);
  expect(usable).toThrow('lifecycle');
  const end_move = vi.spyOn(system, 'end_move').mockClear();
  await restart_worker(system, database, OWNER, id, { now: () => now, rerun_command: true });
  expect(usable).not.toThrow();
  expect(end_move).toHaveBeenCalledExactlyOnceWith('conv_worker', { moved: false });
});

test('Chief and Manager moves retain their own destination after reset and receive their own record', async () => {
  const services = setup();
  const { database, system, registry, home_move } = services;
  registry.work_move_source.mockResolvedValue({ published_branch: null, published_revision: null });
  const home: AwaitedHome = {
    move_id: 'move-1',
    list: { sha256: 'a'.repeat(64), byte_count: 2 },
    note: 'Your home folder came from the old machine.',
  };
  const id = manager(database, 'Move this Manager');
  database.write((tx) => {
    tx.run('UPDATE managers SET manager_account_id=manager_backend WHERE id=?', [id]);
    tx.run('INSERT OR IGNORE INTO agents(agent_key,conversation_id) VALUES (?,NULL)', [
      `manager_${id}`,
    ]);
  });
  for (const owner of [{ kind: 'manager' as const, id }, { kind: 'chief' as const }]) {
    const key = owner.kind === 'chief' ? 'manager_chief' : `manager_${id}`;
    const home_id = owner.kind === 'chief' ? 'chief' : id;
    const move = () => move_work(services, { owner, machine_id: ORIGINAL_MAC_MACHINE_ID });
    const waits = () => database.read((sql) => awaited_home_request(sql, home_id));
    const kill = vi.spyOn(system, 'kill').mockClear();
    // A home that cannot go refuses the move before the stop. So does older code on either side.
    database.write((tx) => tx.run('INSERT OR IGNORE INTO agents(agent_key) VALUES(?)', [key]));
    const running = `running-${home_id}`;
    const values =
      owner.kind === 'chief'
        ? agent_resolve(database)
        : manager_resolve(
            database,
            database.read((sql) => read_manager(sql, id).item),
          );
    await start_agent_conversation(system, database, key, values, { conversation_id: running });
    for (const machine_id of [HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID]) {
      const brings = (value: boolean) =>
        database.write((tx) =>
          tx.run(
            "UPDATE machine_presence SET lease_json=json_set(lease_json,'$.brings_homes',json(?)) WHERE machine_id=?",
            [String(value), machine_id],
          ),
        );
      brings(false);
      expect(await move()).toMatchObject({
        moved: false,
        error: expect.stringMatching(/^Update the machine code on .* cannot move the home/),
      });
      brings(true);
    }
    expect(home_move.prepare).not.toHaveBeenCalled();
    home_move.prepare.mockRejectedValueOnce(new Error('"a.txt" cannot go'));
    expect(await move()).toMatchObject({ moved: false, error: '"a.txt" cannot go' });
    expect(kill).not.toHaveBeenCalled();
    expect(read_agent_conversation(database, key)).toBe(running);
    expect(waits()).toEqual({});
    const target = owner.kind === 'chief' ? { kind: 'chief' as const, id: 'chief' } : owner;
    const available = () => database.read((sql) => require_recipient_available(sql, target));
    // Nobody proved that the agent stopped, so it takes no message until a later move proves it.
    kill.mockRejectedValueOnce(new Error('the stop is unknown'));
    expect(await move()).toMatchObject({ moved: false, error: 'the stop is unknown' });
    expect(available).toThrow('unfinished');
    // After a proven stop, a move that fails leaves the agent ready on its old machine.
    home_move.finish.mockImplementationOnce(async () => {
      expect(available).toThrow('unfinished');
      throw new Error('"b.txt" did not arrive.');
    });
    expect(await move()).toMatchObject({
      moved: false,
      error: expect.stringMatching(/^"b.txt" did not arrive\. The agent stopped and stays on .+\./),
    });
    expect(available).not.toThrow();
    expect(database.read((sql) => agent_machine_id(sql, owner))).toBe(HOME_MACHINE_ID);
    const again = await system.send(running, text_message_content('Go on'), {
      sender_label: 'You',
      sender_message_id: `again-${home_id}`,
    });
    expect(again).toBeInstanceOf(PromptDeliveryStarted);
    kill.mockClear();
    home_move.end.mockClear();
    home_move.finish.mockImplementationOnce(async () => {
      expect(kill).toHaveBeenCalledOnce();
      return { home, note: home.note };
    });
    const result = await move();
    expect(result).toMatchObject({ moved: true, error: null, note: home.note });
    expect(home_move.end).toHaveBeenCalledOnce();
    expect(waits()).toEqual({ home_list: home.list, move_id: 'move-1', move_note: home.note });
    // Until the home arrives, the same move starts the agent again and asks for no other home.
    home_move.prepare.mockClear();
    expect(await move()).toMatchObject({ moved: true, error: null });
    expect(home_move.prepare).not.toHaveBeenCalled();
    database.write((tx) => write_awaited_home(tx, home_id, null));
    expect(await move()).toMatchObject({ moved: false, error: null });
    home_move.end.mockClear();
    const conversation = read_agent_conversation(database, key)!;
    const prompt = system
      .observations(conversation)
      .map((observation) => observation.text)
      .join('\n');
    expect(prompt).toContain(
      owner.kind === 'manager' ? 'Move this Manager' : 'current page for The Boss',
    );
    await reset_agent_conversation(system, database, key);
    expect(database.read((sql) => agent_machine_id(sql, owner))).toBe(ORIGINAL_MAC_MACHINE_ID);
    expect(
      owner.kind === 'chief'
        ? agent_resolve(database).machine_id
        : manager_resolve(
            database,
            database.read((sql) => read_manager(sql, id).item),
          ).machine_id,
    ).toBe(ORIGINAL_MAC_MACHINE_ID);
  }
});

test('bulk moves require a completed server move and preserve individual refusals without moving historical work', async () => {
  const services = setup();
  const { database, registry } = services;
  const ticket = create(database);
  const done = create(database);
  database.write((tx) =>
    tx.run(
      "UPDATE tickets SET stage='done',stage_reviewers='{}',ceiling='done',ceiling_holder=json_object('kind','owner','id','owner'),pending_proposal=NULL WHERE id=?",
      [done.id],
    ),
  );
  const settled = manager(database, 'Settled Manager');
  database.write((tx) => tx.run('UPDATE managers SET settled=1 WHERE id=?', [settled]));
  // A Chief that never started would begin on the new home. This one worked on the old one.
  expect(database.read((sql) => agent_machine_id(sql, { kind: 'chief' }))).toBe(HOME_MACHINE_ID);
  database.write((tx) =>
    tx.run(
      "INSERT INTO agents(agent_key,machine_id) VALUES('manager_chief',?) ON CONFLICT(agent_key) DO UPDATE SET machine_id=excluded.machine_id",
      [HOME_MACHINE_ID],
    ),
  );
  expect(database.read(work_move_status)).toEqual({ move_everything_machine_id: null });
  const { create_operation, read_operations, run_operation } = await import('./operations.ts');
  expect(() => create_operation(services, ORIGINAL_MAC_MACHINE_ID)).toThrow(
    'after a successful server move',
  );
  database.write((tx) => {
    tx.run(
      "INSERT INTO server_link(singleton,server_id,move_number,server_url,state) VALUES(1,'test-server',1,'https://new.example','active')",
    );
    tx.run('UPDATE machines SET is_home=CASE WHEN machine_id=? THEN 1 ELSE 0 END', [
      ORIGINAL_MAC_MACHINE_ID,
    ]);
  });
  expect(database.read(unfinished_work)).toContainEqual({ kind: 'ticket', id: ticket.id });
  expect(database.read(unfinished_work)).not.toContainEqual({ kind: 'ticket', id: done.id });
  expect(database.read(unfinished_work)).not.toContainEqual({ kind: 'manager', id: settled });
  registry.work_move_source.mockRejectedValue(new Error('Push source work first'));
  await run_operation(services, create_operation(services, ORIGINAL_MAC_MACHINE_ID));
  expect(
    database
      .read(read_operations)[0]!
      .items.every(
        ({ result }) =>
          result && !result.moved && result.error?.startsWith('Push source work first'),
      ),
  ).toBe(true);
  expect(read(database, ticket.id).machine_id).toBe(HOME_MACHINE_ID);
  // Reuse this bulk fixture to prove partial background results persist independently.
  registry.work_move_source.mockReset();
  registry.work_move_source.mockRejectedValueOnce(
    new Error('unpushed work in private-folder\nprivate text'),
  );
  registry.work_move_source.mockResolvedValue({ published_branch: null, published_revision: null });
  const operation = create_operation(services, ORIGINAL_MAC_MACHINE_ID);
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    await run_operation(services, operation);
    expect(log).toHaveBeenCalledTimes(1);
    const line = log.mock.calls[0]!.join(' ');
    expect(line).not.toMatch(/unpushed work|private|\n/);
    expect(JSON.parse(line)).toMatchObject({
      operation_id: operation.operation_id,
      item: 0,
      phase: 'verifying',
      failure_code: 'Error',
    });
  } finally {
    log.mockRestore();
  }
  const persisted = database.read((sql) => read_operations(sql, operation.operation_id))[0]!;
  expect(persisted.finished_at_ms).not.toBeNull();
  expect(persisted.items[0]!.result).toMatchObject({
    moved: false,
    error: expect.stringContaining('unpushed work in private-folder'),
  });
  expect(
    persisted.items.slice(1).every((item) => item.result?.error === null && item.result?.moved),
  ).toBe(true);
});

test('move authority follows a handoff, including work queued before it', async () => {
  const services = setup();
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(services.database),
  });
  const app = Fastify();
  app.decorate('executor_registry', services.registry as unknown as HomeExecutorRegistry);
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof PlannerError) reply.code(error.statusCode).send(error.toPayload());
    else reply.send(error);
  });
  const { database } = services;
  const first = { kind: 'manager' as const, id: manager(database, 'First') };
  const next = { kind: 'manager' as const, id: manager(database, 'Next') };
  const ticket = create(database, { manager_id: first.id, stated_holder: OWNER });
  let principal: typeof OWNER = next;
  app.addHook('onRequest', async (request) => {
    Object.assign(request.raw, {
      [IN_PROCESS_REQUEST_CONTEXT]: { principal, conversationId: null },
    });
  });
  registerArea(
    app,
    { prefix: '', routes },
    {
      database: services.database,
      config,
      clock: buildClock(config),
      conversationSystem: services.system,
    },
  );
  try {
    const owner = { kind: 'ticket' as const, id: ticket.id };
    const payload = { owner, machine_id: ORIGINAL_MAC_MACHINE_ID };
    const move = async () => {
      const accepted = await app.inject({ method: 'POST', url: '/work-moves/operations', payload });
      expect(accepted.statusCode).toBe(202);
      const { work_move_runtime } = await import('./operations.ts');
      await work_move_runtime(database).settled();
      return (
        await app.inject('/work-moves/operations?operation_id=' + accepted.json().operation_id)
      ).json().operations[0].items[0].result;
    };
    const denied = async () => {
      for (const path of ['/work-moves', '/work-moves/operations'])
        expect((await app.inject({ method: 'POST', url: path, payload })).json().error.code).toBe(
          'agent_forbidden',
        );
    };
    await denied();
    principal = first;
    const { create_operation, run_operation } = await import('./operations.ts');
    const queued = { ...services, principal };
    const operation = create_operation(queued, payload.machine_id, owner);
    edit(database, ticket, { manager_id: next.id }, first);
    await denied();
    await run_operation(queued, operation);
    expect((await app.inject('/work-moves/operations')).json().operations).toEqual([]);
    expect(services.registry.work_move_source).not.toHaveBeenCalled();
    principal = next;
    expect((await app.inject('/work-moves/operations')).json().operations).toHaveLength(1);
    expect(await move()).toMatchObject({ moved: true, error: null });
    database.write((tx) => apply(tx, 'files_arrived', ticket.id, { now }));
    for (principal of [CHIEF, OWNER]) {
      expect(await move()).toMatchObject({ moved: false, error: null });
    }
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/work-moves/operations',
          payload: { ...payload, override: true },
        })
      ).statusCode,
    ).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/work-moves' })).json()).toEqual({
      move_everything_machine_id: null,
    });
  } finally {
    await app.close();
  }
});

/** Gap: synchronous move coverage cannot prove the browser receives acceptance while
 * source verification waits, or that another screen can recover and follow that work. */
test('browser operation returns before the move, survives reread, rejects duplicate work and retains destination setup phases', async () => {
  const services = setup();
  const { create_operation, read_operations, report_move_setup } = await import('./operations.ts');
  const ticket = create(services.database);
  let release!: (proof: WorkMoveProof) => void;
  const proof = new Promise<WorkMoveProof>((resolve) => {
    release = resolve;
  });
  services.registry.work_move_source.mockImplementation(() => proof);
  const send = services.system.send.bind(services.system);
  vi.spyOn(services.system, 'send').mockImplementation(async (...args) => {
    services.database.write((tx) => report_move_setup(tx, args[0], 'starting_worker', Date.now()));
    return send(...args);
  });
  const config = loadConfig(undefined, {
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DB_PATH: fixture_path(services.database),
  });
  const app = Fastify();
  app.decorate('executor_registry', services.registry as unknown as HomeExecutorRegistry);
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof PlannerError) reply.code(error.statusCode).send(error.toPayload());
    else reply.send(error);
  });
  await app.register(routes, {
    database: services.database,
    saved_keys: saved_keys_at(services.database, config.db_path),
    config,
    clock: buildClock(config),
    conversationSystem: services.system,
    identity: () => ({
      principal: OWNER,
      conversationId: null,
      who: FIRST_PERSON,
      for_whom: null,
    }),
  });
  try {
    const payload = {
      owner: { kind: 'ticket', id: ticket.id },
      machine_id: ORIGINAL_MAC_MACHINE_ID,
    };
    for (const url of ['/work-moves', '/work-moves/everything']) {
      const old = await app.inject({ method: 'POST', url, payload });
      expect(old.json().error.message).toContain('No move started');
    }
    expect(services.database.read(read_operations)).toEqual([]);
    const response = await app.inject({ method: 'POST', url: '/work-moves/operations', payload });
    expect(response.statusCode).toBe(202);
    const operation_id = response.json().operation_id;
    await vi.waitFor(() => expect(services.registry.work_move_source).toHaveBeenCalled());
    const current = (await app.inject({ method: 'GET', url: '/work-moves/operations' })).json()
      .operations[0];
    expect(current).toMatchObject({
      operation_id,
      finished_at_ms: null,
      items: [{ phase: 'verifying', result: null }],
    });
    const repeat = async (machine_id: string) =>
      (
        await app.inject({
          method: 'POST',
          url: '/work-moves/operations',
          payload: { ...payload, machine_id },
        })
      ).json().error.detail;
    expect(await repeat(payload.machine_id)).toEqual({ operation_id });
    expect(await repeat(HOME_MACHINE_ID)).toEqual({});
    expect(() =>
      create_operation(
        services,
        ORIGINAL_MAC_MACHINE_ID,
        payload.owner as { kind: 'ticket'; id: string },
      ),
    ).toThrow('already has a move');
    release({ published_branch: 'ticket/published-work', published_revision: 'a'.repeat(40) });
    await vi.waitFor(() =>
      expect(services.database.read(read_operations)[0]!.finished_at_ms).not.toBeNull(),
    );
    const settled = services.database.read(read_operations)[0]!;
    expect(settled.items[0]!.result).toMatchObject({ moved: true, error: null });
    expect(settled.items[0]!.phases.map((phase) => phase.phase)).toEqual([
      'queued',
      'stopping',
      'verifying',
      'recording',
      'recovering',
      'starting',
      'complete',
    ]);
    expect(settled.items[0]!.phases.every((phase) => phase.finished_at_ms !== null)).toBe(true);
  } finally {
    release({ published_branch: null, published_revision: null });
    await app.close();
  }
});

/** Gap: a restart must never strand durable progress or silently repeat relocation. */
test('server interruption settles unfinished items with their actual destination and preserves completed results', async () => {
  const services = setup();
  const { create_operation, interrupt_operations, read_operations, run_operation } =
    await import('./operations.ts');
  const ticket = create(services.database);
  const done = create_operation(services, ORIGINAL_MAC_MACHINE_ID, {
    kind: 'ticket',
    id: ticket.id,
  });
  await run_operation(services, done);
  const pending = create_operation(services, HOME_MACHINE_ID, { kind: 'ticket', id: ticket.id });
  interrupt_operations(services);
  const operations = services.database.read(read_operations);
  expect(
    operations.find((operation) => operation.operation_id === done.operation_id)!.items[0]!.result,
  ).toMatchObject({ moved: true, error: null });
  const interrupted = operations.find(
    (operation) => operation.operation_id === pending.operation_id,
  )!;
  expect(interrupted.finished_at_ms).not.toBeNull();
  expect(interrupted.items[0]!.phase).toBe('failed');
  expect(interrupted.items[0]!.result).toMatchObject({
    moved: false,
    error: expect.stringContaining('server stopped'),
  });
  expect(read(services.database, ticket.id).machine_id).toBe(ORIGINAL_MAC_MACHINE_ID);
  // Messages of four agents had no new conversation yet, and the server starts closed.
  const { database, system, registry } = services;
  const [archived, deleted] = ['Archived', 'Deleted'].map((title) => manager(database, title));
  const [ended, approved, restarted] = [create(database), create(database), create(database)];
  const wait = (kind: string, id: string) =>
    database.write((tx) =>
      tx.run(
        `INSERT INTO messages(message_id,recipient_kind,recipient_id,sender_kind,sender_id,target,state,queue_order,attempt_id,payload)
          VALUES(?,?,?,'ticket',?,'{}','waiting',1,'a','{"text":"Hi","sender_label":"x","moved_from":"old"}')`,
        [id, kind, id, ticket.id],
      ),
    );
  wait('ticket', ticket.id);
  wait('ticket', ended.id);
  wait('ticket', approved.id);
  wait('ticket', restarted.id);
  wait('manager', archived!);
  wait('manager', deleted!);
  database.write((tx) => {
    tx.run('UPDATE managers SET archived_at=1,settled=1 WHERE id=?', [archived!]);
    delete_manager_rows(tx, deleted!, now);
    tx.run("UPDATE tickets SET stage='done' WHERE id=?", [ended.id]);
    _unlink_give_back_the_claim_and_write_configuration(tx, restarted.id, {
      killed_conversation_id: null,
      now,
    });
  });
  advance(database, approved);
  const states = () =>
    Object.fromEntries(
      database
        .read((sql) =>
          sql.all<{ message_id: string; state: string }>('SELECT message_id,state FROM messages'),
        )
        .map((row) => [row.message_id, row.state]),
    );
  expect([deleted!, approved.id, restarted.id].map((id) => states()[id])).toEqual([
    'refused',
    'discarded',
    'discarded',
  ]);
  // The agent that wrote them hears of each.
  expect(
    database.read((sql) =>
      sql.all("SELECT recipient_id FROM needs WHERE summary LIKE '%was not delivered%'"),
    ),
  ).toEqual([1, 2, 3].map(() => ({ recipient_id: ticket.id })));
  const app = Fastify();
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: fixture_path(database),
    REGULAR_STAFF_TEST_MODE: '1',
  });
  app.decorate('executor_registry', registry as never);
  registerArea(
    app,
    { prefix: '', routes },
    { database, config, clock: buildClock(config), conversationSystem: system },
  );
  system.write_admission.close('update', 'writes_closed');
  await app.ready();
  const resumed = () =>
    database
      .read(read_operations)
      .filter((one) => ![done.operation_id, pending.operation_id].includes(one.operation_id))
      .map((one) => one.items[0]!.owner);
  expect(resumed()).toEqual([]);
  system.write_admission.reopen('update');
  await vi.waitFor(() => expect(resumed()).toEqual([{ kind: 'ticket', id: ticket.id }]));
  await app.close();
  expect([states()[archived!], states()[ended.id]]).toEqual(['waiting', 'waiting']);
});

/** Gap: background work must not continue relocation after producer shutdown seals it. */
test('move lifetime joins its current check and refuses the destination write after shutdown', async () => {
  const services = setup();
  const { create_operation, read_operations, WorkMoveOperationRuntime } =
    await import('./operations.ts');
  const runtime = new WorkMoveOperationRuntime(services.database);
  const ticket = create(services.database);
  let release!: (proof: WorkMoveProof) => void;
  services.registry.work_move_source.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const operation = create_operation(services, ORIGINAL_MAC_MACHINE_ID, {
    kind: 'ticket',
    id: ticket.id,
  });
  runtime.submit(services, operation);
  await vi.waitFor(() => expect(services.registry.work_move_source).toHaveBeenCalled());
  let settled = false;
  const close = runtime.close({ deadline: performance.now() / 1000 + 5 }).then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  release({ published_branch: null, published_revision: null });
  await close;
  expect(read(services.database, ticket.id).machine_id).toBe(HOME_MACHINE_ID);
  expect(services.database.read(read_operations)[0]!.items[0]!.result).toMatchObject({
    moved: false,
    error: expect.stringContaining('server stopped'),
  });
  expect(() => runtime.assert_open()).toThrow('server stopped');
});
