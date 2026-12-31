import { run } from '../cli/main.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { installMiddleware } from '../core/http/middleware.ts';
import { WriteAdmission } from '../environments/write_admission.ts';
import { createDemoExposure } from '../demo/exposure.ts';
import Fastify from 'fastify';
import { expect, test, vi } from 'vitest';
import {
  accept,
  advance,
  create,
  edit,
  fixture,
  manager,
  now,
  propose,
  read,
} from './ticket_fixture.ts';
import { apply } from '../tickets/core/apply.ts';
import { read_ticket } from '../tickets/data/index.ts';
import { ticket_state } from '../tickets/workspace/state.ts';
import { set_manager_settled, update_supervisor } from '../managers/data.ts';
import { OWNER } from '../core/contracts.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import { SignalPublicationCoordinator } from '../conversation/publication/coordinator.ts';
import { createSignalNavigationRuntime } from '../navigation/index.ts';
import { registerArea } from '../core/authority/register.ts';
import { loadConfig } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import type { CurrentViewSnapshot } from '../shared/navigation.ts';
import { finish_owner_messages } from '../conversation/record/data/read_mark.ts';
import { USER_MESSAGE } from '../shared/conversation.ts';
import {
  read_review_queue,
  review_body,
  review_message_positions,
} from '../navigation/views/review_cards.ts';
import type { ReviewQueueTicketEntry } from '../navigation/views/review_queue_contracts.ts';
import {
  initialize_notifications,
  queue_deliveries,
  register_subscription,
} from '../notifications/data.ts';
import { register_device } from '../notifications/apns_data.ts';
import { read_review_cards } from '../notifications/live_activity.ts';
import type { ReviewSkipEntry } from '../review_skips/contracts.ts';
import { skip_working_text_card, WorkingTextStore } from '../memory/working_text/store.ts';
import { skip_claims_card, write_claims_card } from '../review_skips/claims.ts';
import { move_review_cards } from '../review_skips/move.ts';
import { order_review_cards } from '../review_skips/order.ts';
import { read_review_skips, write_review_skips } from '../review_skips/data.ts';

const view = encodeURIComponent(
  JSON.stringify({
    projection_version: 8,
    scope_generation: 1,
    locale: 'en-US',
    selected: { kind: 'chief', id: 'chief' },
    selected_conversation_id: null,
    windows: [],
  }),
);
const snapshotPath = `/api/navigation/view/snapshot?view=${view}`;

async function setup(
  asking = false,
  events: Array<[number, string, object, number?]> = asking
    ? [[1, 'permission_asked', { ask_id: 'ask', title: 'Run', detail: 'ls', options: [] }]]
    : [],
  ticketEvents: Array<[number, string, object]> | null = null,
  keyRequest: object | null = null,
) {
  let producer: SignalPublicationCoordinator | undefined;
  let navigation: ReturnType<typeof createSignalNavigationRuntime> | undefined;
  let attached = false;
  const database = fixture({
    commitSteps: [
      (tx) => producer?.finalize_signal(tx),
      (tx) => {
        if (attached) navigation!.navigationCommitStep(tx);
      },
    ],
  });
  database.write((tx) => {
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'view-epoch',0)");
    tx.run(`INSERT INTO conversations
      (conversation_id,backend_key,model,workspace_folder,access,created_at)
      VALUES('actual','codex','fixture','/synthetic','full',0)`);
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES('manager_chief','actual')");
    for (const [sequence, kind, payload, at = 0] of events)
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('actual',?,?,?,?)",
        [sequence, kind, JSON.stringify(payload), at],
      );
    if (keyRequest)
      tx.run(
        "INSERT INTO connection_key_requests VALUES(?,'actual','chief','chief','{}',?,10,10)",
        [(keyRequest as { request_id: string }).request_id, JSON.stringify(keyRequest)],
      );
  });
  let ticketId: string | null = null;
  if (ticketEvents) {
    ticketId = create(database).id;
    database.write((tx) => {
      tx.run(`INSERT INTO conversations
        (conversation_id,backend_key,model,workspace_folder,access,created_at)
        VALUES('ticket-conversation','codex','fixture','/synthetic','full',0)`);
      start_conversation(tx, ticketId!, 'ticket-conversation');
      for (const [sequence, kind, payload] of ticketEvents)
        tx.run(
          "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('ticket-conversation',?,?,?,0)",
          [sequence, kind, JSON.stringify(payload)],
        );
    });
  }
  producer = new SignalPublicationCoordinator({ database, require_runtime_ownership: () => {} });
  const running = new Set<string>();
  // The questions that the running turn holds. A test that asks or answers one changes these.
  const held = { permissions: new Set<string>(), inputs: new Map<string, unknown>() };
  if (asking)
    for (const [, kind, payload] of [...events, ...(ticketEvents ?? [])]) {
      const { ask_id, request_id } = payload as { ask_id?: string; request_id?: string };
      if (kind === 'permission_asked') held.permissions.add(ask_id!);
      if (kind === 'user_input_requested') held.inputs.set(request_id!, []);
    }
  producer.bind_runtime((id) =>
    asking || running.has(id)
      ? {
          pending_permission_ask_ids: held.permissions,
          pending_user_input_questions: held.inputs,
          answering_request_ids: new Set(),
        }
      : null,
  );
  producer.initialize();
  navigation = createSignalNavigationRuntime(producer);
  navigation.attach();
  attached = true;
  const app = Fastify({ forceCloseConnections: true });
  const config = loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' });
  const admission = new WriteAdmission(null);
  installMiddleware(app, config, admission);
  let revokeSnapshot = false;
  app.addHook('onSend', async (_request, _reply, payload) => {
    if (revokeSnapshot) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      producer!.invalidate('shutdown');
    }
    return payload;
  });
  registerArea(
    app,
    { prefix: '/api/navigation/view', routes: navigation.routes },
    {
      database,
      config,
      clock: buildClock(config),
      signalAuthority: producer,
    },
  );
  await app.ready();
  await navigation.start();
  return {
    app,
    database,
    ticketId,
    running,
    held,
    admission,
    producer,
    navigation,
    revokeSnapshot: () => {
      revokeSnapshot = true;
    },
  };
}

test('navigation_snapshot_admission', async () => {
  const f = await setup();
  try {
    const current = await f.app.inject(snapshotPath);
    expect(current.statusCode).toBe(200);
    expect(current.json()).toMatchObject({
      event: 'snapshot',
      mode: 'current',
      content: {
        records: expect.arrayContaining([
          expect.objectContaining({ kind: 'conversation', id: 'actual' }),
        ]),
      },
    });
    f.revokeSnapshot();
    const response = await f.app.inject(snapshotPath);
    expect(response.statusCode).toBe(503);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual({ detail: 'navigation publication is not ready' });
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

async function checkAgentList(f: Awaited<ReturnType<typeof setup>>, base: string) {
  const parent = manager(f.database, 'Design');
  const other = manager(f.database, 'Research');
  const preview = 'Preview ' + 'large file '.repeat(15).trimEnd();
  f.running.add('research');
  const ticket = create(f.database, { title: 'Check icons' });
  const start = Math.floor(Date.now() / 1000) - 7200;
  f.running.add('actual');
  f.database.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at,machine_id) VALUES('icons','codex','fixture','/synthetic','full',0,?)",
      [ORIGINAL_MAC_MACHINE_ID],
    );
    start_conversation(tx, ticket.id, 'icons');
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES('research','codex','fixture','/synthetic','full',0)",
    );
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES(?,'research')", [
      'manager_' + other,
    ]);
    tx.run("INSERT INTO agents(agent_key,conversation_id) VALUES(?,'actual')", [
      'manager_' + parent,
    ]);
    tx.run("INSERT INTO conversation_events VALUES('actual',1,'agent_message','{}',0)");
    tx.run("INSERT INTO conversation_events VALUES('icons',1,'background_task_started',?,?)", [
      JSON.stringify({ task_id: 'build', task_description: 'npm run build' }),
      start,
    ]);
    tx.run(
      "INSERT INTO conversation_background_tasks VALUES('icons','build','npm run build'),('icons','preview',?)",
      [preview],
    );
  });
  expect(advance(f.database, ticket).stage).toBe('done');
  f.database.write((tx) =>
    tx.run("DELETE FROM navigation_records WHERE kind='conversation' AND id='research'"),
  );
  const cli = (...args: string[]) =>
    run(['agent', 'list', ...args], {
      REGULAR_STAFF_SERVER_URL: base,
      REGULAR_STAFF_ACTOR: 'chief',
    });
  const data = JSON.parse((await cli('--json')).stdout);
  const count = (await f.app.inject(snapshotPath)).json().content.counts.running_conversations;
  expect(count).toBe(3);
  expect(data.running_conversations).toBe(count);
  expect(data.agents).toHaveLength(count);
  expect(data.agents).toMatchObject([
    { kind: 'chief', activity: 'working', background_task_count: 0 },
    {
      kind: 'ticket',
      id: ticket.id,
      activity: 'background',
      machine_id: ticket.machine_id,
      background_task_count: 2,
      background_tasks: [
        { task_description: 'npm run build', started_at: start },
        { task_description: preview, started_at: null },
      ],
    },
    {
      kind: 'manager',
      id: other,
      title: 'Research',
      conversation_id: 'research',
      machine_name: 'Home',
      activity: null,
      reason: 'Missing activity',
    },
  ]);
  const human = (await cli()).stdout;
  expect(human).toContain('3 staff working');
  expect(human).toContain('The Boss · Home · working · background tasks: 0');
  expect(human).toContain(
    'Manager · Research · Home · unknown · background tasks: 0 · Missing activity (research)',
  );
  expect(human).toContain('Worker · Check icons · Home · background · background tasks: 2');
  expect(human).toContain('npm run build · age 2h');
  expect(human).toContain(preview.slice(0, 119) + '… · age unknown');
}

// Inject bypasses Node's header parser, so this fixture goes over loopback to prove a large body
// survives the real HTTP boundary.
test('agent list agrees with navigation and large POST snapshots remain reads during update pauses', async () => {
  const f = await setup();
  const scope = {
    ...JSON.parse(decodeURIComponent(view)),
    windows: Array.from({ length: 60 }, (_, index) => ({
      section: 'rail_tickets',
      owner: { kind: 'manager', id: `${index}-${'m'.repeat(200)}` },
      group: 'all',
      child_filter: 'all',
      anchor: null,
      direction: 'after',
      limit: 0,
    })),
  };
  const body = JSON.stringify(scope);
  expect(Buffer.byteLength(body)).toBeGreaterThan(16 * 1024);
  expect(createDemoExposure().allows('POST', '/api/navigation/view/snapshot')).toBe(true);
  try {
    const base = await f.app.listen({ host: '127.0.0.1', port: 0 });
    await checkAgentList(f, base);
    const read = () =>
      fetch(`${base}/api/navigation/view/snapshot`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-regular-staff-app-sha': 'stale' },
        body,
      });
    const response = await read();
    expect(response.status).toBe(200);
    expect((await response.json()).content.windows).toHaveLength(60);
    f.admission.close('update', 'sealed');
    const paused = await read();
    expect(paused.status).toBe(200);
    expect(paused.headers.get('cache-control')).toBe('no-store');
    expect(await paused.json()).toMatchObject({ event: 'snapshot', scope_generation: 1 });
    const invalid = await f.app.inject({
      method: 'POST',
      url: '/api/navigation/view/snapshot',
      payload: {},
    });
    expect(invalid.statusCode).toBe(400);
    f.revokeSnapshot();
    const revoked = await read();
    expect(revoked.status).toBe(503);
    expect(await revoked.json()).toEqual({ detail: 'navigation publication is not ready' });
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

test('a Chief with an open ask joins Review and not the unread list', async () => {
  const unreadMembers = async (f: Awaited<ReturnType<typeof setup>>) => {
    const request = encodeURIComponent(
      JSON.stringify({
        projection_version: 8,
        scope_generation: 1,
        locale: 'en-US',
        selected: { kind: 'chief', id: 'chief' },
        selected_conversation_id: null,
        windows: [
          {
            section: 'unread',
            owner: null,
            group: 'all',
            child_filter: 'all',
            anchor: null,
            direction: 'after',
            limit: 30,
          },
        ],
      }),
    );
    const response = await f.app.inject(`/api/navigation/view/snapshot?view=${request}`);
    expect(response.statusCode).toBe(200);
    return ((response.json() as CurrentViewSnapshot).content.windows[0]?.members ?? []).map(
      (key) => `${key.kind}:${key.id}`,
    );
  };
  const chiefEntry = (f: Awaited<ReturnType<typeof setup>>) => {
    const queue = f.database.read(read_review_queue);
    expect(queue.available).toBe(true);
    expect(queue.scope).toBe(f.producer.capture().permit.scope);
    return queue.entries.find((entry) => entry.kind === 'conversation' && entry.id === 'actual');
  };
  const permission = (detail: string) => ({
    ask_id: 'ask',
    title: 'Run a command',
    detail,
    options: [{ option_id: 'allow', label: 'Allow', option_kind: 'allow_once' }],
  });
  const events = (detail: string): Array<[number, string, object]> => [
    [1, 'message_to_owner', { text: 'Done' }],
    [2, 'permission_asked', permission(detail)],
    [3, 'tool_call_started', {}],
  ];
  const asking = await setup(true);
  const quiet = await setup(false);
  const answerable = await setup(true, events('ls'));
  const answered = await setup(false, events('ls'));
  const large = permission('x'.repeat(4096));
  const oversized = await setup(true, [[1, 'permission_asked', large]]);
  const keyRequest = {
    kind: 'credential_request',
    request_id: 'key',
    name: 'PROVIDER_KEY',
    provider: 'Provider',
    use: 'Read the measurement',
    auth_kind: 'bearer',
    header_name: null,
    help: null,
    help_url: null,
    replacement: null,
    state: 'pending',
    credential: null,
    delivery: null,
  };
  // An answered permission must not appear even if the conversation still awaits a key.
  const superseded = await setup(true, events('ls'), null, keyRequest);
  superseded.held.permissions.delete('ask');
  superseded.database.write((tx) =>
    tx.run(
      "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('actual',4,'permission_answered',?,0)",
      [JSON.stringify({ ask_id: 'ask', option_id: 'allow' })],
    ),
  );
  const keyed = await setup(
    true,
    [[1, 'permission_asked', permission('ls'), 20]],
    null,
    keyRequest,
  );
  const skipAsk = (f: typeof keyed) => {
    const { kind, id, ask } = chiefEntry(f)!;
    f.database.write((tx) =>
      write_review_skips(tx, [{ kind, id, marks: ask!.skip_mark, at: 21, whole: true }]),
    );
    expect(chiefEntry(f)?.ask?.skipped).toBe(true);
  };
  try {
    expect(chiefEntry(keyed)?.ask).toMatchObject({
      waiting_since: 20,
      pending_ask: { kind: 'permission' },
    });
    skipAsk(keyed);
    keyed.database.write((tx) =>
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('actual',2,'turn_ended','{}',22)",
      ),
    );
    expect(chiefEntry(keyed)).toMatchObject({
      ask: { waiting_since: 10, pending_ask: { kind: 'credential_request', request: keyRequest } },
    });
    expect(keyed.database.read(read_review_queue).counts).toEqual({
      new_entries: 1,
      skipped_entries: 0,
      new_cards: 1,
      skipped_cards: 0,
    });
    answerable.database.write((tx) =>
      update_supervisor(tx, 'chief', { edits: { recap: 'One picture is missing.' }, now: 30 }),
    );
    // Risk: A Review card's read bound is the newest owner message, not the newest event, and its
    // ask shows only while waiting and within the cap.
    expect(chiefEntry(answerable)).toMatchObject({
      message: { latest_sequence: 1, recap: 'One picture is missing.' },
      ask: {
        recap: 'One picture is missing.',
        pending_ask: { kind: 'permission', ...permission('ls') },
      },
    });
    expect(chiefEntry(answered)).toMatchObject({
      message: { latest_sequence: 1 },
      ask: null,
    });
    expect(chiefEntry(oversized)?.ask?.pending_ask).toBeNull();
    skipAsk(oversized);
    oversized.held.permissions.add('another');
    oversized.database.write((tx) =>
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('actual',2,'permission_asked',?,0)",
        [JSON.stringify({ ...large, ask_id: 'another' })],
      ),
    );
    expect(chiefEntry(oversized)?.ask).toMatchObject({ pending_ask: null, skipped: false });
    expect(chiefEntry(superseded)).toMatchObject({
      ask: { pending_ask: { kind: 'credential_request', request: keyRequest } },
    });
    const outside = (await answerable.app.inject(snapshotPath)).json() as CurrentViewSnapshot;
    const plain = outside.content.records.find(
      (record) => record.kind === 'conversation' && record.id === 'actual',
    )?.value;
    expect(plain).toMatchObject({ latest_owner_message_sequence: 1 });
    expect(plain).not.toHaveProperty('pending_ask');
    expect(plain).not.toHaveProperty('pending_ask_identity');
    expect(asking.database.read(read_review_queue)).toMatchObject({
      available: true,
      counts: { new_entries: 1, skipped_entries: 0, new_cards: 1, skipped_cards: 0 },
    });
    expect(await unreadMembers(asking)).toEqual([]);
    expect(quiet.database.read(read_review_queue)).toMatchObject({
      available: true,
      counts: { new_entries: 0, skipped_entries: 0, new_cards: 0, skipped_cards: 0 },
      entries: [],
    });
    // Risk: GET /api/review must refuse to read an unprojected index as an empty queue.
    expect(asking.database.read(review_body)).toMatchObject({
      available: true,
      total: 1,
      cards: [{ kind: 'chief', id: 'chief', title: 'The Boss', waits: ['question'], stage: null }],
    });
    expect(quiet.database.read(review_body)).toEqual({
      available: true,
      total: 0,
      skipped: 0,
      cards: [],
      working_text: null,
      claims: null,
    });
    expect(fixture().read(review_body)).toEqual({
      available: false,
      total: null,
      skipped: null,
      cards: [],
      working_text: null,
      claims: null,
    });
    expect(fixture().read(read_review_queue)).toEqual({
      available: false,
      installation_id: null,
      scope: null,
      counts: null,
      entries: [],
      working_text: null,
      claims: null,
    });
  } finally {
    await asking.app.close();
    asking.navigation.close();
    await quiet.app.close();
    quiet.navigation.close();
    for (const f of [answerable, answered, oversized, superseded, keyed]) {
      await f.app.close();
      f.navigation.close();
    }
  }
});

test('a Ticket waiting on an ask carries its pending_ask on the server Review queue', async () => {
  const ask = {
    request_id: 'request-1',
    questions: [
      {
        question_id: 'colour',
        header: 'Colour',
        question: 'Which colour?',
        options: [{ label: 'Blue', description: 'Calm' }],
        multi_select: false,
        allow_other: false,
      },
    ],
  };
  const f = await setup(true, [], [[1, 'user_input_requested', ask]]);
  try {
    const waiting = () => {
      const queue = f.database.read(read_review_queue);
      expect(queue.available).toBe(true);
      return queue.entries.find((item) => item.kind === 'ticket' && item.id === f.ticketId);
    };
    expect(waiting()).toMatchObject({
      kind: 'ticket',
      id: f.ticketId,
      ask: { pending_ask: { kind: 'user_input', ...ask } },
    });
    // An ordinary question carries neither mark of a form that takes only words and can be declined.
    expect(waiting()?.ask?.pending_ask).toStrictEqual({ kind: 'user_input', ...ask });
    // Distinct risk: an answer to the newer of two questions hid the older one, which still waits.
    const add = (sequence: number, kind: string, payload: object) =>
      f.database.write((tx) =>
        tx.run("INSERT INTO conversation_events VALUES('ticket-conversation',?,?,?,0)", [
          sequence,
          kind,
          JSON.stringify(payload),
        ]),
      );
    f.held.inputs.set('request-2', []);
    const form = {
      request_id: 'request-2',
      can_decline: true,
      questions: ask.questions.map((question) => ({
        ...question,
        allow_other: true,
        text_only: true,
      })),
    };
    add(2, 'user_input_requested', form);
    expect(waiting()?.ask?.pending_ask).toStrictEqual({ kind: 'user_input', ...form });
    expect(waiting()?.cards).toMatchObject([
      { kind: 'ask', request_id: 'request-1' },
      { kind: 'ask', request_id: 'request-2' },
    ]);
    f.held.inputs.delete('request-2');
    add(3, 'user_input_answered', { request_id: 'request-2', answers: [] });
    expect(waiting()).toMatchObject({ ask: { pending_ask: { request_id: 'request-1' } } });
    // Distinct risk: a newer message that the User finished first comes back, or takes the older one
    // with it. Everything else on the page stays, in the order in which it came.
    add(4, USER_MESSAGE, { text: 'First' });
    add(5, USER_MESSAGE, { text: 'Second' });
    const shown = () =>
      waiting()?.cards.map((card) => (card.kind === 'message' ? card.sequence : card.kind));
    expect(shown()).toEqual([4, 5, 'ask']);
    f.database.write((tx) =>
      finish_owner_messages(tx, 'ticket-conversation', { through: 0, sequences: [5] }),
    );
    expect(shown()).toEqual([4, 'ask']);
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

// Risk: the Review queue is a stored projection, so only the real projection can show that a
// parked proposal on a Ticket behind an unfinished blocker is left out of the queue and its
// count, and that finishing the blocker brings it in again.
test('a blocker holds proposals, messages and assignments until it is done', async () => {
  const f = await setup();
  try {
    const blocker = create(f.database, { title: 'Blocker' });
    const blocked = propose(
      f.database,
      create(f.database, {
        title: 'Blocked',
        settle_kickoff: false,
        stated_ceiling: 'needs_what_changes',
        blocked_by_ticket_ids: [blocker.id],
      }),
      'Success proposal',
    );
    expect(blocked.pending_proposal).not.toBeNull();
    expect(blocked.ticket_status).toBe('blocked');
    const parent = { kind: 'manager', id: manager(f.database, 'Example') };
    const reaction = create(f.database, {
      manager_id: parent.id,
      blocked_by_ticket_ids: [blocker.id],
      workflow: {
        ...blocker.workflow,
        specialist_skill: null,
        stages: blocker.workflow.stages.map((stage) =>
          stage.id === 'needs_what_changes'
            ? { ...stage, id: 'needs_reaction', label: 'Reaction', ownership_mode: 'user' as const }
            : stage,
        ),
      },
    });
    f.database.write((tx) => {
      tx.run(
        "INSERT INTO conversations (conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES('react','codex','fixture','/synthetic','full',0)",
      );
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('react',1,'message_to_owner',?,10)",
        [JSON.stringify({ text: 'Progress' })],
      );
      start_conversation(tx, reaction.id, 'react');
    });
    const chief = { kind: 'chief', id: 'chief' };
    const window = (owner: typeof parent, section: string, group: string) => ({
      section,
      owner,
      group,
      child_filter: section === 'children' ? 'active' : 'all',
      anchor: null,
      direction: 'after',
      limit: 9,
    });
    const windows = [
      window(chief, 'rail_tickets', 'all'),
      window(chief, 'children', 'all'),
      window(parent, 'children', 'assigned'),
      window(parent, 'children', 'blocked'),
      window(parent, 'rail_tickets', 'assigned'),
      window(parent, 'rail_tickets', 'all'),
      { ...window(chief, 'active_tickets', 'all'), owner: null, limit: 0 },
    ];
    const content = async () => {
      const request = encodeURIComponent(
        JSON.stringify({
          projection_version: 8,
          scope_generation: 1,
          locale: 'en-US',
          selected: null,
          selected_conversation_id: null,
          windows,
        }),
      );
      const response = await f.app.inject(`/api/navigation/view/snapshot?view=${request}`);
      expect(response.statusCode).toBe(200);
      return (response.json() as CurrentViewSnapshot).content;
    };
    const memberships = async () => (await content()).windows;
    const reactionRow = { total: 1, members: [{ kind: 'ticket', id: reaction.id }] };
    const empty = { total: 0, members: [] };
    const before = await memberships();
    const listed = (...ids: string[]) => ({
      total: ids.length,
      members: ids.sort().map((id) => ({ kind: 'ticket', id })),
    });
    expect(before.slice(2)).toMatchObject([empty, reactionRow, empty, empty, listed(blocker.id)]);
    expect(before[0].total).toBe(1);
    expect(before[0].members).not.toContainEqual({ kind: 'ticket', id: blocked.id });
    expect(before[1].members).toContainEqual({ kind: 'ticket', id: blocked.id });
    expect(f.database.read(review_body)).toEqual({
      available: true,
      total: 0,
      skipped: 0,
      cards: [],
      working_text: null,
      claims: null,
    });
    const flag = (id: string, type: string) =>
      f.database.read(
        (sql) =>
          sql.get<{ active: number }>(
            'SELECT active FROM notification_attention_state WHERE subject_id=? AND notification_type=?',
            [id, type],
          )?.active,
      );
    expect(flag(blocked.id, 'awaiting_approval')).toBe(0);
    expect(flag(reaction.id, 'assigned')).toBe(0);
    expect(flag(reaction.id, 'awaiting_reply')).toBe(1);
    advance(f.database, blocker);
    const after = await memberships();
    expect(after.slice(2)).toMatchObject([
      reactionRow,
      empty,
      reactionRow,
      reactionRow,
      listed(blocked.id, reaction.id),
    ]);
    expect(after[0].total).toBe(1);
    expect(after[0].members).toContainEqual({ kind: 'ticket', id: blocked.id });
    expect(after[1].members).toContainEqual({ kind: 'ticket', id: blocked.id });
    expect(f.database.read(review_body)).toMatchObject({
      available: true,
      total: 2,
      cards: expect.arrayContaining([
        expect.objectContaining({ id: blocked.id, waits: ['proposal'] }),
        expect.objectContaining({ id: reaction.id, waits: ['message'] }),
      ]),
    });
    expect(flag(blocked.id, 'awaiting_approval')).toBe(1);
    expect(flag(reaction.id, 'assigned')).toBe(1);

    // The server sorts a list only when the change names its section.
    const revision = () =>
      f.database.read((sql) =>
        sql.get<{ revision: number }>('SELECT revision FROM navigation_view_meta')!,
      ).revision;
    const turn = async (sequence: number, running: boolean) => {
      const from = revision();
      if (running) f.running.add('react');
      else f.running.delete('react');
      f.database.write((tx) =>
        tx.run("INSERT INTO conversation_events VALUES('react',?,'agent_message','{}',11)", [
          sequence,
        ]),
      );
      const changes = f.database.read((sql) =>
        sql.all<{ footprint: string }>(
          'SELECT footprint FROM navigation_view_changes WHERE revision>?',
          [from],
        ),
      );
      expect(changes).not.toEqual([]);
      expect(changes.filter(({ footprint }) => footprint.includes('rail_tickets'))).toEqual([]);
      const row = (await content()).records.find(
        (record) => record.kind === 'conversation' && record.id === 'react',
      );
      return (row?.value as { attention: { current: { signal: { working: boolean } } } }).attention
        .current.signal.working;
    };
    expect(await turn(2, true)).toBe(true);
    expect(await turn(3, false)).toBe(false);

    const store = (manager_kind: string) =>
      f.database.write((tx) =>
        tx.run(
          "UPDATE navigation_records SET value=json_set(value,'$.manager_kind',?) WHERE kind='ticket' AND id=?",
          [manager_kind, blocked.id],
        ),
      );
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const pages = windows.splice(0, windows.length - 1);
    store('manager');
    for (const _read of [1, 2])
      expect((await memberships()).at(-1)).toMatchObject(listed(reaction.id));
    expect(log.mock.calls).toEqual([[expect.stringContaining(blocked.id)]]);
    log.mockRestore();
    store('chief');
    windows.unshift(...pages);

    const queue = f.database.read(read_review_queue);
    if (!queue.available) throw new Error('Review unavailable');
    const card = queue.entries.find((entry) => entry.id === reaction.id)!;
    f.database.write((tx) =>
      write_review_skips(tx, [
        { kind: 'ticket', id: reaction.id, marks: card.skip_mark, whole: true, at: 1 },
      ]),
    );
    f.database.write((tx) => apply(tx, 'block', blocked.id, reaction.id, now));
    f.database.write((tx) => write_review_skips(tx, []));
    f.database.write((tx) => apply(tx, 'unblock', blocked.id, reaction.id, now));
    const restored = f.database.read(read_review_queue);
    expect(
      restored.available && restored.entries.find((entry) => entry.id === reaction.id)?.skipped,
    ).toBe(true);

    f.database.write((tx) => apply(tx, 'block', blocked.id, reaction.id, now));
    f.database.write((tx) =>
      apply(tx, 'conversation_link_cleared', reaction.id, {
        expected_conversation_id: 'react',
        now,
      }),
    );
    f.database.write((tx) => write_review_skips(tx, []));
    expect(f.database.read(read_review_skips)).toEqual([]);

    const later = advance(
      f.database,
      create(f.database, { title: 'Zulu', now: now + 1 }),
      'needs_consequences',
    );
    const pending = propose(f.database, later, 'Finished', now + 2);
    accept(f.database, pending, 'consequences', null, OWNER, now + 3);
    edit(f.database, blocker, { recap: 'Later edit' }, OWNER, now + 4);
    windows.splice(0, windows.length, {
      ...window(chief, 'children', 'all'),
      child_filter: 'done',
      limit: 1,
    });
    expect(await memberships()).toMatchObject([{ total: 2, members: [{ id: later.id }] }]);
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

// Risk: the Live Activity's count is read from this stored queue, so only the real projection
// shows that it holds one entry per card (a proposal and an ask are two) and that an unreadable
// queue reads as unknown, never as an empty one that would push "All clear.".
test('the Live Activity counts one entry per Review card and treats an unavailable queue as unknown', async () => {
  const f = await setup(true);
  try {
    const ticket = propose(
      f.database,
      create(f.database, {
        title: 'Parked',
        settle_kickoff: false,
        stated_ceiling: 'needs_what_changes',
      }),
      'Success proposal',
    );
    const cards = f.database.read(read_review_cards);
    expect(cards).toHaveLength(2);
    expect(cards).toEqual(
      expect.arrayContaining([
        { key: `ticket:${ticket.id}:proposal`, title: 'Parked', skipped: false },
        { key: 'chief:chief:question', title: 'The Boss', skipped: false },
      ]),
    );
    expect(fixture().read(read_review_cards)).toBeNull();
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

// Risk: every screen shows the group the view sends with a Ticket, so that group must follow the
// Ticket's conversation in the same read.
test('a Ticket goes out with the group its conversation decides in the same read', async () => {
  const question = {
    request_id: 'request-1',
    questions: [
      {
        question_id: 'colour',
        header: 'Colour',
        question: 'Which colour?',
        options: [{ label: 'Blue', description: 'Calm' }],
        multi_select: false,
        allow_other: false,
      },
    ],
  };
  const sent = async (asking: boolean) => {
    const f = await setup(asking, [], [[1, 'user_input_requested', question]]);
    try {
      const request = encodeURIComponent(
        JSON.stringify({
          projection_version: 8,
          scope_generation: 1,
          locale: 'en-US',
          selected: { kind: 'ticket', id: f.ticketId },
          selected_conversation_id: null,
          windows: [],
        }),
      );
      const response = await f.app.inject(`/api/navigation/view/snapshot?view=${request}`);
      expect(response.statusCode).toBe(200);
      const record = (response.json() as CurrentViewSnapshot).content.records.find(
        (row) => row.kind === 'ticket' && row.id === f.ticketId,
      );
      return record?.value as Record<string, unknown> | undefined;
    } finally {
      await f.app.close();
      f.navigation.close();
    }
  };
  expect(await sent(true)).toMatchObject({ group: 'awaiting_answer', needs: 'owner_answer' });
  expect(await sent(false)).toMatchObject({ group: 'agent', needs: 'working' });
});

// Risk: the activity marks each card from the stored queue, so only the real projection proves
// that its parts (proposal place, message sequence, ask identity) match what Review stores when
// the owner skips, per card: a partly skipped entry is part new, and a newer part is new.
test('the Live Activity counts each Review card new or skipped by the shared skips', async () => {
  const f = await setup(true, [
    [1, 'message_to_owner', { text: 'Done' }, 10],
    [2, 'permission_asked', { ask_id: 'ask', title: 'Run', detail: 'ls', options: [] }, 30],
  ]);
  try {
    const ticket = propose(
      f.database,
      create(f.database, {
        title: 'Parked',
        settle_kickoff: false,
        stated_ceiling: 'needs_what_changes',
      }),
      'Success proposal',
      20,
    );
    const state = () =>
      Object.fromEntries(
        f.database.read(read_review_cards)!.map((card) => [card.key, card.skipped]),
      );
    const skip = (entries: ReviewSkipEntry[]) =>
      f.database.write((tx) => write_review_skips(tx, entries));
    const proposal = (order: [number, number]): ReviewSkipEntry => ({
      kind: 'ticket',
      id: ticket.id,
      marks: { proposal: { identity: 'from a phone', order }, messages: {}, asks: {} },
      at: 1,
      whole: true,
    });
    const chief = (marks: Partial<ReviewSkipEntry['marks']>, at: number): ReviewSkipEntry => ({
      kind: 'conversation',
      id: 'actual',
      marks: { proposal: null, messages: {}, asks: {}, ...marks },
      at,
      whole: false,
    });
    const placed: [number, number] = [ticket.pending_proposal!.created_at, ticket.proposal_id];
    const proposalKey = `ticket:${ticket.id}:proposal`;
    expect(state()).toEqual({
      [proposalKey]: false,
      'chief:chief:message:': false,
      'chief:chief:question': false,
    });
    skip([chief({ messages: { actual: 1 } }, 2)]);
    const snapshot = (await f.app.inject(snapshotPath)).json() as CurrentViewSnapshot;
    expect(snapshot.content.counts.review).toBe(2);
    expect(f.database.read(review_body)).toMatchObject({
      total: 2,
      skipped: 0,
      cards: [
        { kind: 'chief', waits: ['message', 'question'], waiting_since: 10 },
        { kind: 'ticket', waits: ['proposal'], waiting_since: 20 },
      ],
    });
    expect(state()).toMatchObject({ 'chief:chief:message:': true, 'chief:chief:question': false });
    const ask = f.database
      .read(read_review_queue)
      .entries.find((entry) => entry.id === 'actual')!.ask!;
    skip([chief(ask.skip_mark, 3), proposal([placed[0] - 1, 0])]);
    expect(state()).toEqual({
      [proposalKey]: false,
      'chief:chief:message:': true,
      'chief:chief:question': true,
    });
    skip([proposal(placed)]);
    expect(Object.values(state())).toEqual([true, true, true]);
    // A skipped message is already waiting at opening, even if a later question hides it.
    const positions = () =>
      f.database.read((sql) => review_message_positions(sql, 'chief', 'chief'));
    expect(positions()).toEqual({ actual: 1 });
    expect(f.database.read((sql) => review_message_positions(sql, 'ticket', ticket.id))).toEqual(
      {},
    );
    f.database.write((tx) =>
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('actual',9,'message_to_owner','{}',0)",
      ),
    );
    expect(positions()).toEqual({ actual: 9 });
    expect(state()).toEqual({
      [proposalKey]: true,
      'chief:chief:message:': false,
      'chief:chief:question': true,
    });
    // Risk: a new message on a skipped page waits without the earlier one that explains it.
    expect(f.database.read(review_body)).toMatchObject({ total: 2, skipped: 1 });

    // Risk: a command moves some of its cards and then refuses, or a moved card comes back wrong.
    const move = (
      to: 'new' | 'skipped',
      ...cards: Parameters<typeof move_review_cards>[1]['cards']
    ) => f.database.write((tx) => move_review_cards(tx, { to, cards }, 4));
    const ticketCard = { kind: 'ticket', id: ticket.id } as const;
    const chiefCard = { kind: 'chief', id: 'chief' } as const;
    expect(() => move('new', ticketCard, { kind: 'ticket', id: 't_gone' })).toThrow('t_gone');
    expect(state()[proposalKey]).toBe(true);
    move('new', ticketCard, chiefCard);
    expect(Object.values(state())).toEqual([false, false, false]);
    expect(f.database.read(review_body)).toMatchObject({ total: 2, skipped: 0 });
    move('skipped', ticketCard, chiefCard);
    expect(Object.values(state())).toEqual([true, true, true]);
    expect(f.database.read(review_body)).toMatchObject({ total: 2, skipped: 2 });

    // Risk: a place outlives its wait or its pile, or a refused order changes some cards.
    const order = (cards: string[], at_ms = 60_000) =>
      f.database.write((tx) => order_review_cards(tx, { cards }, at_ms));
    const shown = () =>
      f.database
        .read(review_body)
        .cards.map(
          ({ kind, waits, placed }) => `${kind} ${waits.join()}${placed ? ' placed' : ''}`,
        );
    const oldestFirst = ['chief message,question', 'ticket proposal'];
    const ticketFirst = ['ticket proposal placed', 'chief message,question'];
    expect(shown()).toEqual(oldestFirst);
    order([ticket.id]);
    expect(shown()).toEqual(ticketFirst);
    expect(f.database.read(read_review_queue).entries.map((entry) => entry.id)).toEqual([
      ticket.id,
      'actual',
    ]);
    expect(() => order(['chief', 't_gone'])).toThrow('t_gone');
    expect(shown()).toEqual(ticketFirst);
    order(['chief']);
    expect(shown()).toEqual(['chief message,question placed', 'ticket proposal placed']);
    order([]);
    expect(shown()).toEqual(oldestFirst);
    order([ticket.id]);
    move('new', ticketCard);
    expect(shown()).toEqual(oldestFirst);
    move('skipped', ticketCard);
    expect(shown()).toEqual(oldestFirst);
    // Skip on a card that is already skipped keeps its place.
    order([ticket.id]);
    move('skipped', ticketCard);
    skip([{ ...proposal(placed), at: 70_000 }]);
    expect(shown()).toEqual(ticketFirst);
    // The proposal began to wait at 20 seconds, after this order.
    order([ticket.id], 19_000);
    expect(shown()).toEqual(oldestFirst);
    // An older unread message keeps the card waiting, but a replaced proposal still ends the place.
    f.database.write((tx) => {
      tx.run(
        "INSERT INTO conversations(conversation_id,backend_key,model,workspace_folder,access,created_at) VALUES('parked','codex','fixture','/synthetic','full',0)",
      );
      tx.run(
        "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES('parked',1,'message_to_owner','{}',5)",
      );
      start_conversation(tx, ticket.id, 'parked');
    });
    order(['chief', ticket.id]);
    const place = () =>
      f.database.read(read_review_queue).entries.find((entry) => entry.id === ticket.id)!.place;
    expect(place()).toBe(1);
    propose(f.database, ticket, 'Replaced proposal', 70);
    expect(place()).toBe(null);
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

// Risk: settling a Manager previously left its child Tickets' unread messages and asks in Review
// (the production stale-item bug).
test('settling a Manager drops child Ticket proposals, messages and asks from Review until it returns', async () => {
  const f = await setup(true);
  try {
    const createConversation = (id: string, text: string, asks = true) =>
      f.database.write((tx) => {
        tx.run(
          `INSERT INTO conversations
            (conversation_id,backend_key,model,workspace_folder,access,created_at)
            VALUES(?,'codex','fixture','/synthetic','full',0)`,
          [id],
        );
        tx.run(
          "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES(?,1,'message_to_owner',?,10)",
          [id, JSON.stringify({ text })],
        );
        if (!asks) return;
        tx.run(
          "INSERT INTO conversation_events(conversation_id,sequence,kind,payload,created_at) VALUES(?,2,'permission_asked',?,11)",
          [id, JSON.stringify({ ask_id: 'ask', title: 'Run', detail: 'ls', options: [] })],
        );
      });
    f.database.write((tx) => {
      tx.run(
        "INSERT INTO managers(id,project_id,title,manager_backend,manager_model,settled,sidebar_position,created_at,updated_at) VALUES('m-settled','project_vylo','Settling Manager','codex','sample-primary',0,0,1,1)",
      );
      tx.run(
        "INSERT INTO managers(id,project_id,title,manager_backend,manager_model,settled,sidebar_position,created_at,updated_at) VALUES('m-live','project_vylo','Live Manager','codex','sample-primary',0,1,1,1)",
      );
    });
    const childMsg = create(f.database, {
      title: 'Child With Message And Ask',
      settle_kickoff: true,
      manager_id: 'm-settled',
    });
    const childProp = propose(
      f.database,
      create(f.database, {
        title: 'Child With Proposal And Message',
        settle_kickoff: false,
        stated_ceiling: 'needs_what_changes',
        manager_id: 'm-settled',
      }),
      'Parked brief proposal',
    );
    createConversation('conv-child-msg', 'Child message 1');
    createConversation('conv-child-prop', 'Child message 2');
    f.database.write((tx) => {
      start_conversation(tx, childMsg.id, 'conv-child-msg');
      start_conversation(tx, childProp.id, 'conv-child-prop');
    });

    const ticketEntries = (): ReviewQueueTicketEntry[] => {
      const queue = f.database.read(read_review_queue);
      if (!queue.available) return [];
      return queue.entries.filter(
        (entry): entry is ReviewQueueTicketEntry => entry.kind === 'ticket',
      );
    };
    const liveCardKeys = () => f.database.read(read_review_cards)!.map((card) => card.key);
    const reviewCount = async () =>
      ((await f.app.inject(snapshotPath)).json() as CurrentViewSnapshot).content.counts.review;

    expect(
      ticketEntries()
        .map((entry) => entry.id)
        .sort(),
    ).toEqual([childMsg.id, childProp.id].sort());
    expect(ticketEntries().find((e) => e.id === childMsg.id)).toMatchObject({
      proposal: null,
      messages: [{ conversation_id: 'conv-child-msg' }],
      ask: { conversation_id: 'conv-child-msg' },
    });
    expect(ticketEntries().find((e) => e.id === childProp.id)).toMatchObject({
      proposal: { ticket_id: childProp.id },
      messages: [{ conversation_id: 'conv-child-prop' }],
      ask: { conversation_id: 'conv-child-prop' },
    });
    expect(await reviewCount()).toBe(3);

    f.database.write((tx) => apply(tx, 'block', childProp.id, childMsg.id, now));
    expect(ticketEntries().find((e) => e.id === childMsg.id)).toMatchObject({
      messages: [],
      ask: { conversation_id: 'conv-child-msg' },
    });
    expect(liveCardKeys()).toContain(`ticket:${childMsg.id}:question`);
    expect(liveCardKeys()).not.toContain(`ticket:${childMsg.id}:message:conv-child-msg`);
    const alert = (id: string, type: string) =>
      f.database.read(
        (sql) =>
          sql.get<{ active: number }>(
            'SELECT active FROM notification_attention_state WHERE subject_id=? AND notification_type=?',
            [id, type],
          )?.active,
      );
    const answerAlert = () => alert(childMsg.id, 'awaiting_answer');
    const approvalAlert = () => alert(childProp.id, 'awaiting_approval');
    expect(answerAlert()).toBe(1);
    const crew = async () =>
      ((await f.app.inject(snapshotPath)).json() as CurrentViewSnapshot).content.working_tickets;
    const atWork = (id: string) => ({ id, parent_kind: 'manager', parent_id: 'm-settled' });
    expect(await crew()).toMatchObject([childMsg.id, childProp.id].sort().map(atWork));
    expect((await crew()).find(({ id }) => id === childMsg.id)?.group).toBe('blocked');
    const everySidebarIsTold = () =>
      f.database.read(
        (sql) =>
          JSON.parse(
            sql.get<{ footprint: string }>(
              'SELECT footprint FROM navigation_view_changes ORDER BY revision DESC LIMIT 1',
            )!.footprint,
          ).globals,
      );
    f.database.write((tx) => assign(tx, childMsg.id, 'm-live'));
    expect((await crew()).find(({ id }) => id === childMsg.id)?.parent_id).toBe('m-live');
    expect(everySidebarIsTold()).toBe(true);
    f.database.write((tx) => assign(tx, childMsg.id, 'm-settled'));
    f.database.write((tx) => apply(tx, 'unblock', childProp.id, childMsg.id, now));
    expect(everySidebarIsTold()).toBe(true);
    expect((await crew()).find(({ id }) => id === childMsg.id)?.group).toBe('awaiting_answer');
    const settle = (settled: boolean) =>
      f.database.write((tx) =>
        set_manager_settled(tx, 'm-settled', {
          settled,
          principal: OWNER,
          clock: buildClock(loadConfig(undefined, { REGULAR_STAFF_TEST_MODE: '1' })),
        }),
      );
    // No conversation: settlement must reach a proposal that has none.
    const quietProp = propose(
      f.database,
      create(f.database, {
        title: 'Child With Proposal Only',
        settle_kickoff: false,
        stated_ceiling: 'needs_what_changes',
        manager_id: 'm-settled',
      }),
      'Parked quiet proposal',
    );
    expect(alert(quietProp.id, 'awaiting_approval')).toBe(1);
    expect(approvalAlert()).toBe(1);
    settle(true);
    expect(alert(quietProp.id, 'awaiting_approval')).toBe(0);
    expect(approvalAlert()).toBe(0);
    f.database.write((tx) => apply(tx, 'delete', quietProp.id, { principal: OWNER, now }));
    const window = {
      group: 'all',
      child_filter: 'all',
      anchor: null,
      direction: 'after',
      limit: 60,
    };
    const settledParent = async (sections: { section: string; owner: object | null }[]) => {
      const request = JSON.stringify({
        ...JSON.parse(decodeURIComponent(view)),
        windows: sections.map((section) => ({ ...window, ...section })),
      });
      const { content } = (
        await f.app.inject(`/api/navigation/view/snapshot?view=${encodeURIComponent(request)}`)
      ).json() as CurrentViewSnapshot;
      return content.records.find(({ kind, id }) => kind === 'manager' && id === 'm-settled')
        ?.value;
    };
    const settledList = { section: 'settled', owner: null };
    expect(await settledParent([settledList])).not.toHaveProperty('recap');
    // The list admits the Manager as a lean record first. Its Tickets then need the full one.
    expect(
      await settledParent([
        settledList,
        { section: 'children', owner: { kind: 'manager', id: 'm-settled' } },
      ]),
    ).toMatchObject({ recap: expect.any(String), project_id: 'project_vylo' });
    const active = (await f.app.inject('/api/navigation/view/working-agents')).json();
    const counts = (await f.app.inject(snapshotPath)).json().content.counts;
    expect(active.running_conversations).toBe(counts.running_conversations);
    expect(active.agents).toHaveLength(active.running_conversations);
    expect(active.agents).toMatchObject([
      {
        kind: 'chief',
        id: 'chief',
        title: 'The Boss',
        conversation_id: 'actual',
        activity: 'waiting_for_you',
      },
      {
        kind: 'ticket',
        id: childMsg.id,
        title: childMsg.title,
        conversation_id: 'conv-child-msg',
        activity: 'waiting_for_you',
      },
      {
        kind: 'ticket',
        id: childProp.id,
        title: childProp.title,
        conversation_id: 'conv-child-prop',
        activity: 'waiting_for_you',
      },
    ]);
    expect(answerAlert()).toBe(0);
    expect(ticketEntries()).toEqual([]);
    const queue = f.database.read(read_review_queue);
    expect(queue.entries.find((entry) => entry.kind === 'conversation')).toMatchObject({
      owner_kind: 'chief',
      project_id: null,
    });
    expect(await reviewCount()).toBe(1);
    expect(f.database.read(review_body).cards.map((c) => c.id)).toEqual(['chief']);
    expect(liveCardKeys().filter((key) => key.startsWith('ticket:'))).toEqual([]);
    // The Ticket itself still says that its proposal waits, so the User can decide it there.
    const stillParked = read(f.database, childProp.id);
    expect(f.database.read((sql) => ticket_state(sql, stillParked, false))).toMatchObject({
      group: 'awaiting_approval',
      awaiting_approval: true,
    });

    f.database.write((tx) => assign(tx, childProp.id, 'm-live'));
    expect(ticketEntries()).toMatchObject([
      {
        id: childProp.id,
        proposal: {
          ticket_id: childProp.id,
          waiting_since: childProp.pending_proposal!.created_at,
        },
      },
    ]);
    expect(approvalAlert()).toBe(1);
    f.database.write((tx) => assign(tx, childProp.id, 'm-settled'));
    expect(approvalAlert()).toBe(0);

    f.database.write((tx) => assign(tx, childMsg.id, 'm-live'));
    expect(ticketEntries().find((e) => e.id === childMsg.id)).toMatchObject({
      messages: [{ conversation_id: 'conv-child-msg' }],
      ask: { conversation_id: 'conv-child-msg' },
    });

    f.database.write((tx) => assign(tx, childMsg.id, 'm-settled'));
    expect(ticketEntries()).toEqual([]);
    settle(false);
    expect(approvalAlert()).toBe(1);
    expect(answerAlert()).toBe(1);
    // The old question returns without an alert: its newest edge is already decided.
    expect(
      f.database.read((sql) =>
        sql.get(
          "SELECT decided FROM notification_attention_edges WHERE subject_id=? AND notification_type='awaiting_answer' ORDER BY generation DESC LIMIT 1",
          [childMsg.id],
        ),
      ),
    ).toEqual({ decided: 1 });
    expect(
      ticketEntries()
        .map((entry) => entry.id)
        .sort(),
    ).toEqual([childMsg.id, childProp.id].sort());
    expect(ticketEntries().find((e) => e.id === childProp.id)?.messages).toHaveLength(1);

    f.database.write((tx) => {
      apply(tx, 'worker_restarted', childMsg.id, { killed_conversation_id: 'conv-child-msg', now });
      apply(tx, 'worker_restarted', childProp.id, {
        killed_conversation_id: 'conv-child-prop',
        now,
      });
    });
    expect(ticketEntries()).toMatchObject([
      {
        id: childProp.id,
        waiting_since: childProp.pending_proposal!.created_at,
        messages: [],
        ask: null,
      },
    ]);
    expect(await reviewCount()).toBe(2);
    expect(await crew()).toEqual([]);

    // A conversation with a question changes the Review count, and that tells every sidebar too.
    createConversation('conv-child-last', 'Child message 3', false);
    f.database.write((tx) => {
      start_conversation(tx, childMsg.id, 'conv-child-last');
      apply(tx, 'block', childProp.id, childMsg.id, now);
    });
    expect(await crew()).toMatchObject([atWork(childMsg.id)]);
    expect(advance(f.database, read(f.database, childMsg.id)).stage).toBe('done');
    expect(await crew()).toEqual([]);
    expect(everySidebarIsTold()).toBe(true);

    // One press on reopen or move must not send an alert for every old proposal that returns.
    f.database.write((sql) => {
      initialize_notifications(sql, now);
      register_subscription(sql, {
        endpoint: 'https://quiet.invalid',
        p256dh: 'key',
        auth: 'auth',
        now,
      });
      register_device(sql, {
        device_token: 'aa',
        bundle_id: 'invalid.panels',
        environment: 'development',
        now,
      });
    });
    /** The Tickets whose proposal one pass delivers, on the web and on the iPhone. */
    const delivered = () =>
      f.database.write((sql) => {
        const tables = ['notification_deliveries', 'notification_apns_deliveries'];
        for (const table of tables) sql.run(`DELETE FROM ${table}`);
        queue_deliveries(sql, now);
        return tables.map((table) =>
          sql
            .all<{ subject_id: string }>(
              `SELECT subject_id FROM ${table} WHERE notification_type='awaiting_approval' ORDER BY subject_id`,
            )
            .map((row) => row.subject_id),
        );
      });
    const both = (...ids: string[]) => [ids.sort(), ids.sort()];
    const inReview = () => ticketEntries().map((entry) => entry.id);
    const ticket = () => create(f.database, { manager_id: 'm-settled' });
    delivered();
    const [seen, unseen, moved] = [ticket(), ticket(), ticket()];
    const managerHeld = edit(f.database, ticket(), {
      ceiling_holder: { kind: 'manager', id: 'm-settled' },
    });
    for (const parked of [seen, moved, managerHeld]) propose(f.database, parked, 'Parked');
    expect(delivered()).toEqual(both(seen.id, moved.id));

    settle(true);
    propose(f.database, unseen, 'Filed while settled');
    expect(inReview()).toEqual([]);
    f.database.write((tx) => assign(tx, moved.id, 'm-live'));
    expect(inReview()).toEqual([moved.id]);
    expect(delivered()).toEqual(both());
    settle(false);
    expect(inReview()).toEqual(expect.arrayContaining([seen.id, unseen.id, moved.id]));
    expect(delivered()).toEqual(both());

    // What comes after the return alerts as usual, also on a Ticket that returned.
    const later = ticket();
    propose(f.database, later, 'Later');
    accept(f.database, read(f.database, seen.id), 'what_changes', 'needs_implementation');
    propose(f.database, read(f.database, seen.id), 'Next stage');
    expect(delivered()).toEqual(both(later.id, seen.id));

    // A review that the move takes from the settled Manager is new to the User.
    settle(true);
    edit(f.database, read(f.database, managerHeld.id), {
      manager: { kind: 'manager', id: 'm-live' },
      ceiling_holder: OWNER,
    });
    expect(delivered()).toEqual(both(managerHeld.id));
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

// Risk: clients previously loaded only a 60-card Review window and guessed counts for skipped
// entries beyond 60.
// Risk: claims stand among the entries, where an installed iPhone app stops reading Review.
// Risk: the first text on how to work with the User is hidden in Settings, or comes back after a skip.
// Risk: a skipped card of claims stays away when a night finds more, or comes back without a new one.
test('server-evaluated skips stay exact beyond 60 Review entries when an item past 60 changes', async () => {
  const f = await setup(false);
  try {
    const ids: string[] = [];
    for (let index = 0; index < 65; index += 1) {
      const ticket = propose(
        f.database,
        create(f.database, {
          title: `Ticket ${index}`,
          settle_kickoff: false,
          stated_ceiling: 'needs_what_changes',
        }),
        `Brief ${index}`,
      );
      ids.push(ticket.id);
    }
    const before = f.database.read(read_review_queue);
    expect(before.available).toBe(true);
    expect(before.counts).toEqual({
      new_entries: 65,
      skipped_entries: 0,
      new_cards: 65,
      skipped_cards: 0,
    });
    const skips: ReviewSkipEntry[] = before.entries.map((entry) => ({
      kind: entry.kind,
      id: entry.id,
      marks: entry.skip_mark,
      at: 100,
      whole: true,
    }));
    f.database.write((tx) => write_review_skips(tx, skips));
    const allSkipped = f.database.read(read_review_queue);
    expect(allSkipped.counts).toEqual({
      new_entries: 0,
      skipped_entries: 65,
      new_cards: 0,
      skipped_cards: 65,
    });
    const lastId = ids[64];
    propose(
      f.database,
      f.database.read((sql) => read_ticket(sql, lastId)),
      'Brief 64 again',
    );
    const after = f.database.read(read_review_queue);
    expect(after.counts).toEqual({
      new_entries: 1,
      skipped_entries: 64,
      new_cards: 1,
      skipped_cards: 64,
    });
    expect(after.entries.find((entry) => entry.id === lastId)?.skipped).toBe(false);
    const claims_after = (waiting: number[]) => {
      f.database.write((tx) =>
        write_claims_card(
          tx,
          waiting.map((id) => ({ id, found_at: id * 10 })),
        ),
      );
      const { claims, ...queue } = f.database.read(read_review_queue);
      expect({ ...queue, claims: null }).toEqual(after);
      return claims;
    };
    expect(claims_after([7, 9])).toEqual({
      claims: 2,
      newest: 9,
      waiting_since: 70,
      skipped: false,
    });
    f.database.write((tx) => skip_claims_card(tx, 9));
    expect(claims_after([7])).toEqual({ claims: 1, newest: 7, waiting_since: 70, skipped: true });
    expect(claims_after([7, 10])).toEqual({
      claims: 2,
      newest: 10,
      waiting_since: 70,
      skipped: false,
    });
    expect(claims_after([])).toBe(null);

    const texts = new WorkingTextStore(f.database, () => new Date(5000));
    const card = () => f.database.read(read_review_queue).working_text;
    const writes = (text: string) => texts.save_learned(texts.read(), { text, reason: 'New.' });
    writes('Write short.');
    expect(card()).toEqual({ text: 'Write short.', waiting_since: 5, skipped: false });
    expect(f.database.read(review_body)).toMatchObject({ total: 65, working_text: card() });
    const skip_words = (text: string) => f.database.write((tx) => skip_working_text_card(tx, text));
    skip_words('Older.');
    expect(card()?.skipped).toBe(false);
    skip_words('Write short.');
    writes('Write short.');
    texts.use_free();
    expect(card()?.skipped).toBe(true);
    writes('Write shorter.');
    expect(card()).toMatchObject({ text: 'Write shorter.', skipped: false });
    texts.change({ locked: true });
    expect(card()).toBeNull();
    texts.change({ locked: false });
    texts.change({ use: texts.read().waiting! });
    writes('Write long.');
    expect(card()).toBeNull();
    expect(texts.read()).toMatchObject({ text: 'Write long.', waiting: null });
  } finally {
    await f.app.close();
    f.navigation.close();
  }
});

function start_conversation(tx: TransactionSql, ticket_id: string, conversation_id: string) {
  apply(tx, 'conversation_started', ticket_id, {
    conversation_id,
    backend: 'codex',
    model: 'fixture',
    reasoning_effort: null,
    now,
  });
}
function assign(tx: TransactionSql, ticket_id: string, manager_id: string) {
  apply(tx, 'edit', ticket_id, {
    edit: { manager: { kind: 'manager', id: manager_id } },
    title_max_chars: 200,
    principal: OWNER,
    now,
  });
}
