import { choose_program_modes } from '../agent_access/index.ts';
import { FILE_PART_QUERY, type FilePart } from '../files/contracts.ts';
import { keep_writers } from '../files/page_writers.ts';
import { seed_card } from '../conversation/account_readings/fixture.ts';
import { read_account } from '../conversation/account_readings/index.ts';
import {
  AgentMessageCompleted,
  BackgroundTaskStarted,
  BackgroundTaskEnded,
  VendorSessionCursorRebound,
} from '../conversation/backends/contracts.ts';
import { scripted_instance_controls } from '../drivers/testing/registry.ts';
/** A phone resend of a first message, whose response was lost, to each conversation owner. */
import { once } from 'node:events';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import WebSocket from 'ws';
import type { LiveEnvelope, LiveResponse } from '../live_updates/contracts.ts';
import { PromptDeliveryRefused } from '../conversation/contracts.ts';
import { settle_message_without_row } from '../message_delivery/data/messages.ts';
import { MINIMUM_SUPPORTED_BUILD } from '../ios_compatibility/policy.ts';
import { afterEach, expect, test, vi } from 'vitest';
import { startServer } from '../core/start.ts';
import type { StartedServer } from '../core/start.ts';
import { SqliteProcessConversationSystem } from '../conversation/system.ts';
import { ConversationMessageFiles } from '../conversation/record/message_files.ts';
import { BackendStateStore, bind_model_source } from '../conversation/backend_state.ts';
import { HOME_MACHINE_ID } from '../execution_identity.ts';
import { ScriptedBackendRegistry } from '../conversation/testing/scripted_registry.ts';
import { create_backend_runtime } from '../conversation/snapshot/composition.ts';
import { RecordingBackendProbeEnvironment } from '../conversation/snapshot/recording_environment.ts';
import { create_test_environment_runtime } from '../environments/testing/composition.ts';
import {
  canonical_ticket_execution_refusal,
  conversation_execution_refusal,
} from '../tickets/execution_admission.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { create_manager } from '../managers/data.ts';
import { live_frames } from '../live_updates/testing/client.ts';
import { create, fixture, fixture_path } from './ticket_fixture.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

// Risk: the phone resends the exact body of a first message (null conversation_id, the same
// sender_message_id, and the creation-only backend_key, model and reasoning_effort) after its
// response was lost. The server could start a second conversation, record the message twice,
// or refuse the repeat with a 4xx because the creation fields now meet an existing conversation.
// Gap: no test sent the same owner body twice. One real server, because each owner has its own
// route and dispatcher branch. Each owner gets two concurrent copies (the phone timed out while
// the first was still in flight) and then a third copy after both settled.
test('a repeated first message reaches each owner once and the repeat is answered like the first', async () => {
  const database = fixture();
  const path = fixture_path(database);
  const root = dirname(path);
  const ticket = create(database, { title: 'Repeat Ticket' });
  const manager = database.write((tx) => {
    // The rows application bootstrap writes and the rules seed lacks.
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'repeat-view',0)");
    tx.run("INSERT INTO conversation_runtime_epoch VALUES(1,'repeat')");
    tx.run(
      "INSERT INTO manager_launch_defaults(singleton,employee_account_id,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES(1,'codex','codex','sample-manager','high')",
    );
    return create_manager(tx, {
      title: 'Repeat Manager',
      project_id: 'project_other',
      clock: { nowUnix: () => 0, now: () => new Date(0) } as never,
    });
  });
  for (const [key, value] of Object.entries({
    REGULAR_STAFF_DB_PATH: path,
    REGULAR_STAFF_WORKSPACE_ROOT: root,
    REGULAR_STAFF_PORT: '0',
    REGULAR_STAFF_SERVER_URL: 'http://127.0.0.1:0',
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_DISPATCH_ENABLED: 'false',
    REGULAR_STAFF_DISPATCHER_LOCK_PATH: join(root, 'dispatcher.lock'),
    REGULAR_STAFF_LOGS_DIR: join(root, 'logs'),
    REGULAR_STAFF_BACKUP_DIR: join(root, 'backups'),
    REGULAR_STAFF_CREDENTIAL_KEY_PATH: path + '.credential-key',
    REGULAR_STAFF_SERVER_CONTROL_SOCKET: join(root, 'control.sock'),
    REGULAR_STAFF_APP_ROOT: resolve(import.meta.dirname, '../..'),
  }))
    vi.stubEnv(key, value);
  const failures = vi.spyOn(console, 'error');
  const registry = new ScriptedBackendRegistry();
  let server: StartedServer | undefined;
  try {
    const snapshot = vi.fn(async () => {
      throw new Error('unexpected launch probe');
    });
    const start = () =>
      startServer({
        beforePublication: (db) =>
          bind_model_source(db, () => ({ retained: () => null, snapshot })),
        createEnvironments: create_test_environment_runtime,
        createBackendServices: (context) =>
          create_backend_runtime({
            database: context.database,
            config: context.config,
            now: () => context.clock.now(),
            environment: new RecordingBackendProbeEnvironment(),
          }),
        createConversationCore(context) {
          return registry.attach_core(
            new SqliteProcessConversationSystem({
              store: context.record.store,
              execution_refusal: (id) =>
                context.database.read((sql) =>
                  conversation_execution_refusal(sql, id, canonical_ticket_execution_refusal),
                ),
              delivery_model_refusal: (backend, model, ticket_id) =>
                new BackendStateStore(context.database).delivery_model_refusal(
                  backend,
                  model,
                  ticket_id,
                ),
              backend_registry: registry.registry,
              message_files: new ConversationMessageFiles(context.config.db_path),
              require_runtime_ownership: context.require_runtime_ownership,
              require_signal_current: () => context.publication.current_read(),
              save_attempt: context.publication.save_attempt,
              publish_event: (event) => context.record.live_tail.publish_event(event),
              publish_frame: (id, frame) => context.record.live_tail.publish_frame(id, frame),
              publish_status_changed: (id) => context.record.live_tail.publish_status_changed(id),
            }),
          );
        },
      });
    server = await start();
    const call = async (
      method: 'GET' | 'POST' | 'DELETE',
      route: string,
      body?: string,
      iosBuild?: number,
    ) => {
      const response = await fetch(server!.address + '/api' + route, {
        method,
        headers: {
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(iosBuild === undefined
            ? {}
            : {
                'x-regular-staff-ios-build': String(iosBuild),
                'x-regular-staff-client': JSON.stringify({
                  kind: 'ios',
                  device_id: 'phone',
                  version: '1',
                  build: iosBuild,
                  closed_pages: 1,
                  page_links: 1,
                }),
              }),
        },
        ...(body === undefined ? {} : { body }),
      });
      return { status: response.status, body: (await response.json()) as Record<string, any> };
    };
    // A send answers at acceptance. Its stored outcome reports the delivery.
    const settled = (kind: string, id: string, sender_message_id: string) =>
      vi.waitFor(async () => {
        const read = await call(
          'GET',
          `/conversation/owner-sends/${sender_message_id}?owner_kind=${kind}&owner_id=${id}`,
        );
        expect(read.body.outcome?.outcome).not.toBe('pending');
        return read.body.outcome;
      });
    const conversations = () =>
      database.read((sql) =>
        sql.all<{ conversation_id: string }>('SELECT conversation_id FROM conversations'),
      );
    const prompts = (sender_message_id: string) =>
      database.read((sql) =>
        sql.all<{ conversation_id: string; kind: string }>(
          `SELECT conversation_id, kind FROM conversation_events
           WHERE json_extract(payload,'$.sender_message_id')=? AND kind LIKE 'prompt%'`,
          [sender_message_id],
        ),
      );
    const owners = [
      {
        kind: 'chief',
        id: 'chief',
        base: '/managers/chief/conversation',
        link: () =>
          database.read(
            (sql) =>
              sql.get<{ conversation_id: string | null }>(
                "SELECT conversation_id FROM agents WHERE agent_key='manager_chief'",
              )?.conversation_id,
          ),
      },
      {
        kind: 'ticket',
        id: ticket.id,
        base: `/tickets/${ticket.id}/conversation`,
        link: () =>
          database.read(
            (sql) =>
              sql.get<{ conversation_id: string | null }>(
                'SELECT conversation_id FROM tickets WHERE id=?',
                [ticket.id],
              )?.conversation_id,
          ),
      },
      {
        kind: 'manager',
        id: manager.id,
        base: `/managers/${manager.id}/conversation`,
        link: () =>
          database.read(
            (sql) =>
              sql.get<{ conversation_id: string | null }>(
                'SELECT conversation_id FROM agents WHERE agent_key=?',
                [manager.manager_agent_key],
              )?.conversation_id,
          ),
      },
    ];
    // A cold Chief, a saved Worker model and a new Manager pick must reach the real
    // delivery checks even when the machine cannot refresh an obsolete list.
    expect(
      database.read(
        (sql) =>
          read_account(sql, {
            machine_id: HOME_MACHINE_ID,
            backend_key: 'codex',
            account_id: 'codex',
          }).snapshot,
      ),
    ).toBeNull();
    const first_bodies = new Map<string, string>();
    for (const owner of owners) {
      if (owner.kind === 'ticket')
        database.write((tx) =>
          seed_card(
            tx,
            HOME_MACHINE_ID,
            'codex',
            { models_complete: true, available_models: [{ model_id: 'older' }] },
            new Date(0),
          ),
        );
      const before = conversations().length;
      const start = await call('GET', owner.base + '/start-values');
      expect(start).toMatchObject({
        status: 200,
        body: { backend_key: expect.any(String), model: expect.any(String) },
      });
      expect(start.body).toHaveProperty('reasoning_effort');
      // The phone's first message: no conversation_id key, the picker's creation choices, and
      // its default steer mode. The resend is the same bytes.
      const sender_message_id = `repeat-${owner.kind}`;
      const body = JSON.stringify({
        content: [{ piece: 'text', text: `hello ${owner.kind}` }],
        sender_label: 'You',
        mode: 'steer',
        backend_key: start.body.backend_key,
        model: owner.kind === 'manager' ? 'new-manager-model' : start.body.model,
        reasoning_effort: start.body.reasoning_effort,
        sender_message_id,
        sent_at_unix_milliseconds: 1_783_166_400_000,
      });
      first_bodies.set(owner.kind, body);
      const send = () => call('POST', owner.base + '/send', body);
      const concurrent = await Promise.all([send(), send()]);
      for (const reply of concurrent) expect(reply, owner.kind).toMatchObject({ status: 200 });
      const id = concurrent[0].body.conversation_id;
      expect(typeof id, owner.kind).toBe('string');
      // The first answers at acceptance. The repeat answers accepted while the message is
      // pending, or its final answer once it settled, and never sends it again.
      expect(concurrent[0].body, owner.kind).toEqual({
        conversation_id: id,
        fate: 'accepted',
        message_id: sender_message_id,
      });
      expect(
        [concurrent[0].body, { conversation_id: id, fate: 'started' }],
        owner.kind,
      ).toContainEqual(concurrent[1].body);
      expect(await settled(owner.kind, owner.id, sender_message_id), owner.kind).toEqual({
        message_id: sender_message_id,
        conversation_id: id,
        outcome: 'delivered',
        refusal_reason: null,
        refusal_code: null,
        reason: null,
        conversation_removed: false,
      });
      const later = await send();
      expect(later, owner.kind).toEqual({
        status: 200,
        body: { conversation_id: id, fate: 'started' },
      });
      expect(conversations().length - before, owner.kind).toBe(1);
      expect(owner.link(), owner.kind).toBe(id);
      expect(prompts(sender_message_id), owner.kind).toEqual([
        { conversation_id: id, kind: 'prompt' },
      ]);
      // A list from before launch cannot invalidate the next turn either.
      const model = JSON.parse(body).model;
      expect(
        database.read((sql) =>
          sql.get('SELECT model FROM conversations WHERE conversation_id=?', [id]),
        ),
      ).toEqual({ model });
      expect(
        new BackendStateStore(database).delivery_model_refusal(start.body.backend_key, model, id),
      ).toBeNull();
      const children = await registry.inspect(id);
      expect(children, owner.kind).toHaveLength(1);
    }
    expect(snapshot).not.toHaveBeenCalled();
    // Gap: an HTML file of a message can run with the login of the User. It opens as a page only in
    // a sealed frame, also when it was sent without a media type.
    const chief_conversation = owners[0]!.link()!;
    const message_files = new ConversationMessageFiles(path);
    for (const media_type of [
      'text/html',
      'image/svg+xml',
      'application/xhtml+xml',
      'application/octet-stream',
    ]) {
      const kept = await message_files.keep(chief_conversation, Buffer.from('<p>"Hi"</p>'), {
        media_type,
      });
      const address = `${server.address}/api/conversation/conversations/${chief_conversation}/files/${kept.stored_file_id}`;
      const page = await fetch(address + '?sealed_page');
      expect(page.headers.get('content-security-policy')).toBe('sandbox allow-scripts allow-forms');
      expect(await page.text()).toMatch(
        /<iframe sandbox="allow-scripts allow-forms" srcdoc="[^"]*<p>&quot;Hi&quot;<\/p>"/,
      );
      const plain = await fetch(address);
      expect(await plain.text()).toBe('<p>"Hi"</p>');
      expect(plain.headers.get('content-security-policy')).toBe(
        media_type === 'application/octet-stream' ? null : 'sandbox',
      );
    }
    // The home does not keep who sent a file, so one program that asks first is enough.
    database.write((tx) => choose_program_modes(tx, { codex: 'ask_for_approval' }, 1));
    const sent = await message_files.keep(chief_conversation, Buffer.from('<p>"Hi"</p>'), {
      media_type: 'text/html',
    });
    const sent_address = `${server.address}/api/conversation/conversations/${chief_conversation}/files/${sent.stored_file_id}`;
    for (const query of ['?sealed_page', ''])
      expect((await fetch(sent_address + query)).headers.get('connection-allowlist')).toBe('()');
    database.write((tx) => choose_program_modes(tx, { codex: 'full_access' }, 1));
    // Gap: two devices could each answer a live page, and a page could change after its message.
    const worker = owners.find(({ kind }) => kind === 'ticket')!;
    const conversation_id = worker.link()!;
    const artifacts = join(root, 'files', 'tickets', ticket.id, 'artifacts');
    await mkdir(artifacts, { recursive: true });
    await writeFile(join(artifacts, 'dot.png'), 'dot');
    await writeFile(join(artifacts, 'notes.txt'), 'private');
    await writeFile(join(artifacts, 'look.css'), '@import "look.css";');
    const others = '<img src="notes.txt"><link rel="stylesheet" href="look.css">';
    await writeFile(join(artifacts, 'plan.html'), `<h1>First</h1><img src="dot.png">${others}`);
    const folder = `/files/tickets/${ticket.id}/artifacts`;
    const question =
      '<title>Pick</title>\n<form data-answers><button name="Size">Small</button></form>';
    const conversation = `/conversation/conversations/${conversation_id}`;
    const rows = async (build?: number) =>
      (await call('GET', `${conversation}/view?lens=full`, undefined, build)).body.page.items;
    // The test server starts the conversation reader on the first read, before the timed wait for new pages.
    expect((await rows()).some((item: { pages?: number[] }) => item.pages)).toBe(false);
    await registry.child(conversation_id).emit(
      new AgentMessageCompleted({
        content: text_message_content(
          `Two pages:\n\n${question}\n\n![Plan](${folder}/plan.html)\n\nEnd.`,
        ),
      }),
    );
    await registry.child(conversation_id).flush_events();
    const message = await vi.waitFor(async () => {
      const row = (await rows()).find((item: { pages?: number[] }) => item.pages);
      expect(row?.pages).toEqual([0, 1]);
      return row;
    });
    const open_copy = (place: number, headers = {}) =>
      fetch(
        `${server!.address}/api${conversation}/files/page_${message.source_sequence}_${place}`,
        { headers },
      );
    const copy = async (place: number) => (await open_copy(place)).text();
    const plan = await copy(1);
    // A page can send what it holds, so it gets no text file. A style that names itself must end.
    expect(plan).toBe(
      `<h1>First</h1><img src="data:image/png;base64,${btoa('dot')}">` +
        others.replace('look.css', `data:text/css;base64,${btoa('@import "look.css";')}`),
    );
    // The copy can hold private files of its agent.
    const other = await open_copy(1, { authorization: 'Bearer other' });
    expect(await other.json()).toMatchObject({ error: { code: 'agent_forbidden' } });
    expect(await copy(0)).toBe(question);
    const offline = await fetch(
      `${server!.address}/api${conversation}/files/page_${message.source_sequence}_0?sealed_page`,
      { headers: { 'x-regular-staff-offline': '1' } },
    );
    expect(offline.headers.get('x-regular-staff-offline')).toBe('complete');
    expect(await offline.text()).toBe(question);
    await writeFile(join(artifacts, 'plan.html'), 'Second');
    expect(await copy(1)).toBe(plan);
    // A client that requests page links gets the saved copies in message order.
    const on_phone = (await rows(MINIMUM_SUPPORTED_BUILD)).find(
      (item: { source_sequence: number }) => item.source_sequence === message.source_sequence,
    );
    const file = `/api${conversation}/files/page_${message.source_sequence}`;
    expect(on_phone.body.value.content).toEqual([
      {
        piece: 'text',
        text: `Two pages:\n\n[Pick.html](${file}_0)\n\n[Plan.html](${file}_1)\n\nEnd.`,
      },
    ]);
    // A message from before the home kept pages. Its HTML is in its text, but its file can be another now.
    database.write((tx) =>
      tx.run('DELETE FROM conversation_message_pages WHERE sequence=?', [message.source_sequence]),
    );
    const old = (await rows(MINIMUM_SUPPORTED_BUILD)).find(
      (item: { source_sequence: number }) => item.source_sequence === message.source_sequence,
    );
    expect(old.body.value.content[0].text).toBe(
      `Two pages:\n\n[Pick.html](${file}_0)\n\n![Plan](${folder}/plan.html)\n\nEnd.`,
    );
    await rm(
      join(root, 'files', 'conversations', conversation_id, `page_${message.source_sequence}_0`),
    );
    expect(await copy(0)).toBe(question);
    database.write((tx) => {
      for (const place of [0, 1])
        tx.run(
          'INSERT INTO conversation_message_pages(conversation_id,sequence,place) VALUES (?,?,?)',
          [conversation_id, message.source_sequence, place],
        );
    });
    // Each page in a message has the access of the agent that wrote it, also from an open old tab.
    const browser = (closed_pages?: number) => ({
      'x-regular-staff-client': JSON.stringify({
        kind: 'browser',
        device_id: 'laptop',
        version: '1',
        closed_pages,
      }),
    });
    const text_for = async (headers: Record<string, string>) => {
      const view = await fetch(`${server!.address}/api${conversation}/view?lens=full`, { headers });
      const { page } = (await view.json()) as { page: { items: Record<string, any>[] } };
      return page.items.find(({ source_sequence }) => source_sequence === message.source_sequence)!
        .body.value.content[0].text as string;
    };
    const part_of = async (place: number, client = browser(3)) => {
      const id = `page_${message.source_sequence}_${place}`;
      const address = `${server!.address}/api${conversation}/files/${id}?${FILE_PART_QUERY}=0`;
      return (await (await fetch(address, { headers: client })).json()) as FilePart;
    };
    expect(await part_of(0)).not.toHaveProperty('closed');
    database.write((tx) => choose_program_modes(tx, { codex: 'ask_for_approval' }, 2));
    expect(await part_of(0)).toMatchObject({ closed: true, size: question.length });
    const old_app = await part_of(0, browser());
    expect(Buffer.from(old_app.base64, 'base64').toString()).toContain('update the app');
    expect(await text_for(browser())).toContain(`[Pick.html](${file}_0)`);
    expect(await text_for(browser(3))).toContain(question);
    expect((await open_copy(0)).headers.get('connection-allowlist')).toBe('()');
    // Another program that asks first closes only the page that its agent wrote.
    database.write((tx) => {
      choose_program_modes(tx, { codex: 'full_access', claude: 'default' }, 3);
      tx.run(
        `INSERT INTO conversations(conversation_id,backend_key,workspace_folder,identity_environment_variables,access,created_at)
          VALUES('other-writer','claude','/other','[["PLAN_ACTOR","chief"]]','full',1)`,
      );
      const id = `${conversation_id}/page_${message.source_sequence}_1`;
      const writers = [{ kind: 'chief', id: '' }] as const;
      keep_writers(tx, { kind: 'ticket', id: worker.id }, id, 1, writers);
    });
    expect(await part_of(0)).not.toHaveProperty('closed');
    expect(await part_of(1)).toMatchObject({ closed: true });
    database.write((tx) => choose_program_modes(tx, { claude: 'bypassPermissions' }, 4));
    const answer = (device: string, size: string, place = 0, mode = 'steer') =>
      call(
        'POST',
        worker.base + '/send',
        JSON.stringify({
          conversation_id,
          content: [{ piece: 'text', text: `Size: ${size}` }],
          sender_label: 'You',
          mode,
          sender_message_id: `answer-${device}`,
          answers_page: {
            sequence: message.source_sequence,
            place,
            fields: [['Size', [size]]],
          },
        }),
      );
    const answers_pages = [0, 1].map((place) => ({
      sequence: message.source_sequence,
      place,
      fields: [['Size', ['Small']]],
    }));
    const both = (id: string) =>
      call(
        'POST',
        worker.base + '/send',
        JSON.stringify({
          conversation_id,
          content: [{ piece: 'text', text: 'Both small' }],
          sender_label: 'You',
          mode: 'queue',
          sender_message_id: id,
          answers_pages,
        }),
      );
    expect((await both('pair')).status).toBe(200);
    settle_message_without_row(
      database,
      conversation_id,
      'pair',
      new PromptDeliveryRefused({ refusal_reason: 'stopped_before_delivery' }),
    );
    expect(await settled(worker.kind, worker.id, 'pair')).toMatchObject({
      outcome: 'refused',
      answers_pages,
    });
    await call('DELETE', conversation + '/held-prompts/pair');
    expect((await both('pair-again')).status).toBe(200);
    await call('DELETE', conversation + '/held-prompts/pair-again');
    const answers = await Promise.all([answer('laptop', 'Small'), answer('phone', 'Large')]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const [taken, refused] = answers[0].status === 200 ? ['laptop', 'phone'] : ['phone', 'laptop'];
    expect(await settled(worker.kind, worker.id, `answer-${refused}`)).toMatchObject({
      outcome: 'refused',
      refusal_reason: 'page_answered',
    });
    expect(
      (await call('GET', `${conversation}/page-answers/page_${message.source_sequence}_0`)).body,
    ).toEqual({ fields: [['Size', [taken === 'laptop' ? 'Small' : 'Large']]] });
    expect((await call('GET', `${conversation}/view`)).body.status.answered_pages).toEqual([
      `${message.source_sequence}:0`,
    ]);
    expect((await both('pair-late')).status).toBe(409);
    expect((await answer('no-page', 'Small', 7)).status).toBe(400);
    // A message that the User withdraws gives its page back.
    expect((await answer('withdrawn', 'Small', 1, 'queue')).status).toBe(200);
    const answered = async () =>
      (await call('GET', `${conversation}/view`)).body.status.answered_pages.length;
    expect(await answered()).toBe(2);
    await call('DELETE', `${conversation}/held-prompts/answer-withdrawn`);
    expect(await answered()).toBe(1);
    // A refused answer keeps its page and its fields, so a retry can answer only that page.
    expect((await answer('refused', 'Small', 1, 'queue')).status).toBe(200);
    settle_message_without_row(
      database,
      conversation_id,
      'answer-refused',
      new PromptDeliveryRefused({ refusal_reason: 'stopped_before_delivery' }),
    );
    expect(await answered()).toBe(1);
    expect(await settled(worker.kind, worker.id, 'answer-refused')).toMatchObject({
      outcome: 'refused',
      answers_page: {
        sequence: message.source_sequence,
        place: 1,
        fields: [['Size', ['Small']]],
      },
    });
    await call('DELETE', `${conversation}/held-prompts/answer-refused`);
    // Gap: a second tab could send an uncertain answer again after the first tab did.
    expect((await answer('uncertain', 'Small', 1, 'queue')).status).toBe(200);
    database.write((tx) =>
      tx.run(
        "UPDATE messages SET state='uncertain',outcome=? WHERE message_id='answer-uncertain'",
        [JSON.stringify({ fate: 'uncertain' })],
      ),
    );
    expect((await answer('again', 'Small', 1, 'queue')).status).toBe(200);
    const page_of_uncertain = async () =>
      (await settled(worker.kind, worker.id, 'answer-uncertain')).answers_page;
    expect(await page_of_uncertain()).toEqual({
      sequence: message.source_sequence,
      place: 1,
      fields: [['Size', ['Small']]],
    });
    expect((await answer('second-tab', 'Small', 1)).status).toBe(409);
    settle_message_without_row(
      database,
      conversation_id,
      'answer-uncertain',
      new PromptDeliveryRefused({ refusal_reason: 'stopped_before_delivery' }),
    );
    expect(await page_of_uncertain()).toMatchObject({ place: 1 });
    await call('DELETE', `${conversation}/held-prompts/answer-again`);
    // A list can lose a model that still runs, as Claude's did after an account switch. Each
    // owner route must still deliver to an agent on that model.
    for (const owner of owners) {
      const child = registry.child(owner.link()!);
      await child.finish();
      await child.flush_events();
    }
    const supported_model = 'available-model';
    database.write((tx) =>
      seed_card(tx, HOME_MACHINE_ID, 'codex', {
        models_complete: true,
        available_models: [{ model_id: supported_model, display_name: 'Available Model' }],
      }),
    );
    for (const owner of owners) {
      const conversation_id = owner.link()!;
      const text = `Retry these same words to ${owner.kind}`;
      const submission = {
        conversation_id,
        content: [{ piece: 'text', text }],
        sender_label: 'You',
        mode: 'queue',
        sender_message_id: `unlisted-${owner.kind}-model`,
      };
      const response = await call('POST', owner.base + '/send', JSON.stringify(submission));
      const result = await settled(owner.kind, owner.id, submission.sender_message_id);
      expect({ response, result }, owner.kind).toMatchObject({
        response: { status: 200, body: { conversation_id, fate: 'accepted' } },
        result: { outcome: 'delivered', refusal_reason: null },
      });
      const unlisted = registry.child(conversation_id);
      await unlisted.finish();
      await unlisted.flush_events();
      const retry_id = `retry-${owner.kind}-model`;
      const body = JSON.stringify({
        ...submission,
        model: supported_model,
        sender_message_id: retry_id,
      });
      const route = owner.base + '/send';
      if (owner.kind === 'ticket') {
        // Hold the browser's socket answer until the HTTP fallback has completed.
        // Use the existing conversation and model retry so both routes do real delivery.
        const socket = new WebSocket(server!.address + '/api/live', { origin: server!.address });
        try {
          await once(socket, 'open');
          const frames: LiveEnvelope[] = [];
          socket.on('message', (data) => frames.push(JSON.parse(String(data))));
          socket.send(
            JSON.stringify({
              op: 'hello',
              client: { kind: 'browser', device_id: 'retry', version: '1' },
            }),
          );
          await vi.waitFor(() =>
            expect(frames[0]).toMatchObject({ kind: 'ready', data: { requests: true } }),
          );
          socket.pause();
          socket.send(JSON.stringify({ op: 'request', id: 1, path: '/api' + route, body }));
          const receipts = () =>
            database.read((sql) =>
              sql.all('SELECT message_id FROM messages WHERE message_id=?', [retry_id]),
            );
          await vi.waitFor(() => expect(receipts()).toHaveLength(1));
          const fallback = await call('POST', route, body);
          expect(fallback).toMatchObject({ status: 200, body: { conversation_id } });
          socket.resume();
          await vi.waitFor(() => {
            const answer = frames.find((frame) => frame.kind === 'response')?.data as LiveResponse;
            expect(answer).toMatchObject({ id: 1, status: 200 });
            expect(JSON.parse(answer.body)).toMatchObject({ conversation_id, fate: 'accepted' });
          });
          expect(receipts()).toHaveLength(1);
        } finally {
          socket.terminate();
        }
      } else {
        const retry = await call('POST', route, body);
        expect(retry).toMatchObject({ status: 200, body: { conversation_id, fate: 'accepted' } });
      }
      expect(await settled(owner.kind, owner.id, retry_id)).toMatchObject({
        conversation_id,
        outcome: 'delivered',
      });
      expect(prompts(retry_id)).toEqual([{ conversation_id, kind: 'prompt' }]);
      expect(await registry.child(conversation_id).inspect()).toMatchObject({
        delivered_text: expect.arrayContaining([text]),
      });
      expect(owner.link()).toBe(conversation_id);
      expect(prompts(`repeat-${owner.kind}`)).toEqual([{ conversation_id, kind: 'prompt' }]);
    }
    // Native builds use these same routes without a sender ID. Reuse the three linked owners
    // and the same private host so the compatibility check exercises actual HTTP and queue output.
    const held_notices = (id: string) =>
      database.read((sql) =>
        sql.all<{ held_prompt_id: string; state: string; text: string }>(
          "SELECT message_id AS held_prompt_id, state, json_extract(payload,'$.text') AS text FROM messages WHERE conversation_id=? AND state IN ('waiting','sending') ORDER BY queue_order",
          [id],
        ),
      );
    const phone_queue = (id: string) => {
      const lookup = '/conversation/conversations/' + id;
      const path = (held: string) => lookup + '/held-prompts/' + held;
      return {
        read: () => call('GET', lookup, undefined, MINIMUM_SUPPORTED_BUILD),
        steer: async (held: string) =>
          (await call('POST', path(held) + '/promote', '{"mode":"steer"}', MINIMUM_SUPPORTED_BUILD))
            .body,
        remove: async (held: string) =>
          (await call('DELETE', path(held), undefined, MINIMUM_SUPPORTED_BUILD)).body,
      };
    };
    for (const owner of owners) {
      const conversation_id = owner.link()!;
      // A phone renders a control for every held prompt. Only the User copy can have one.
      const phone = phone_queue(conversation_id);
      let text = 'reply without a sender ID';
      if (owner.kind === 'ticket') {
        scripted_instance_controls(
          registry.registry,
          'codex',
        ).capabilities.turns.wakesOnBackgroundCompletion = false;
        const child = registry.child(conversation_id);
        for (const task_id of ['agent:a', 'agent:b', 'command:1', 'command:2']) {
          const task_description = task_id.startsWith('agent:') ? 'Check' : 'run ' + task_id;
          await child.emit(new BackgroundTaskStarted({ task_id, task_description }), null);
          await child.emit(new BackgroundTaskEnded({ task_id, task_status: 'completed' }), null);
        }
        await child.emit(
          new BackgroundTaskEnded({ task_id: 'command:2', task_status: 'completed' }),
          null,
        );
        await child.flush_events();
        await vi.waitFor(() =>
          expect(
            database.read((sql) =>
              sql.all(
                "SELECT 1 FROM conversation_events WHERE conversation_id=? AND kind='background_task_ended'",
                [conversation_id],
              ),
            ),
          ).toHaveLength(4),
        );
        const notices = held_notices(conversation_id);
        expect(notices).toHaveLength(1);
        text = notices[0].text;
        expect(await phone.steer(notices[0].held_prompt_id)).toEqual({ promoted: false });
        expect(await phone.remove(notices[0].held_prompt_id)).toEqual({ discarded: false });
      }
      const body = JSON.stringify({
        conversation_id,
        content: [{ piece: 'text', text }],
        sender_label: 'You',
        mode: 'queue',
      });
      const send = owner.base + '/send';
      if (owner.kind === 'manager') {
        const old = JSON.stringify({
          ...JSON.parse(body),
          sender_message_id: 'old-file',
          content: [
            { piece: 'text', text },
            { piece: 'image', media_type: 'image/png', data: 'iVBORw0KGgo=' },
          ],
        });
        expect(await call('POST', send, old, MINIMUM_SUPPORTED_BUILD)).toMatchObject({
          status: 422,
          body: { detail: 'This file was sent in an old way. Attach it again.' },
        });
        expect(
          database.read((sql) => sql.get("SELECT 1 FROM messages WHERE message_id='old-file'")),
        ).toBeUndefined();
        expect(await call('POST', send, body, MINIMUM_SUPPORTED_BUILD - 1)).toMatchObject({
          status: 426,
          body: { error: { code: 'ios_update_required' } },
        });
      }
      expect(await call('POST', send, body, MINIMUM_SUPPORTED_BUILD)).toEqual({
        status: 200,
        body: { conversation_id, fate: 'queued', queue_position: 1 },
      });
      const view = await phone.read();
      expect(view).toMatchObject({
        status: 200,
        body: {
          conversation_id,
          held_prompts: [{ sender_label: 'owner', text }],
          pending_messages: [],
        },
      });
      if (owner.kind === 'ticket') {
        expect(await phone.steer(view.body.held_prompts[0].held_prompt_id)).toMatchObject({
          promoted: true,
          fate: 'injected',
        });
        await call('POST', send, body, MINIMUM_SUPPORTED_BUILD);
        const again = (await phone.read()).body.held_prompts[0];
        expect(await phone.remove(again.held_prompt_id)).toEqual({ discarded: true });
        const child = registry.child(conversation_id);
        const late = { task_id: 'command:late', task_description: 'Late result' };
        await child.emit(new BackgroundTaskStarted(late), null);
        const before = (await child.inspect()).delivered_text.length;
        await child.configure('write_prompt', { barrier: 'task-notice' });
        await child.finish();
        await child.wait_for_barrier('task-notice');
        try {
          // A completion before the native receipt must create a separate durable notice.
          await child.emit(
            new BackgroundTaskEnded({ task_id: late.task_id, task_status: 'completed' }),
            null,
          );
          await child.flush_events();
          await vi.waitFor(() =>
            expect(held_notices(conversation_id)).toMatchObject([
              { state: 'sending', text },
              { state: 'waiting', text: expect.stringContaining(late.task_description) },
            ]),
          );
          const dispatch = await phone.read();
          expect(dispatch.body).toMatchObject({ held_prompts: [], pending_messages: [] });
          const prompt = (await child.inspect()).delivered_text.at(-1)!;
          expect(prompt).toContain(text);
          expect(prompt).not.toContain(late.task_description);
          expect(prompt.match(/Check \(agent:[ab]\)|run command:[12]/g)).toEqual([
            'Check (agent:a)',
            'Check (agent:b)',
            'run command:1',
            'run command:2',
          ]);
        } finally {
          await child.release('task-notice');
        }
        await child.finish();
        await vi.waitFor(() => expect(held_notices(conversation_id)).toEqual([]), {
          timeout: 5000,
        });
        const prompts = (await child.inspect()).delivered_text.slice(before);
        expect(prompts).toHaveLength(2);
        expect(prompts[1].match(/Late result/g)).toEqual(['Late result']);
        expect(prompts[1]).not.toMatch(/Check \(agent:|run command:/);
      }
    }
    for (const reconnect of [false, true]) {
      const frames = live_frames(
        server!.address,
        {
          kind: 'conversation_view',
          conversation_id: owners[2].link()!,
          params: { lens: 'full', transcript: 'true' },
        },
        AbortSignal.timeout(8000),
      );
      const first = (await frames.next()).value;
      await frames.return(undefined);
      expect(first?.kind, reconnect ? 'reconnect' : 'initial connection').toBe('snapshot');
      expect(JSON.stringify(first?.data)).toContain('hello manager');
    }
    // A missing HTTP response before reset must neither create nor send to a second Chief.
    const chief = owners[0];
    const first = chief.link()!;
    expect((await call('POST', '/managers/chief/conversation/reset')).status).toBe(200);
    const repeated = await call(
      'POST',
      '/managers/chief/conversation/send',
      first_bodies.get('chief'),
    );
    expect(repeated).toEqual({ status: 200, body: { conversation_id: first, fate: 'started' } });
    expect(chief.link()).toBeNull();
    expect(prompts('repeat-chief')).toEqual([{ conversation_id: first, kind: 'prompt' }]);
    const chief_lookup = '/conversation/owner-sends/repeat-chief?owner_kind=chief&owner_id=chief';
    expect((await call('GET', chief_lookup)).body).toEqual({
      outcome: {
        message_id: 'repeat-chief',
        conversation_id: first,
        outcome: 'delivered',
        refusal_reason: null,
        refusal_code: null,
        reason: null,
        conversation_removed: false,
      },
    });
    expect(
      (
        await call(
          'POST',
          chief.base + '/send',
          JSON.stringify({ ...JSON.parse(first_bodies.get('chief')!), mode: 'queue' }),
        )
      ).status,
    ).toBe(422);
    expect((await call('POST', owners[2].base + '/send', first_bodies.get('chief'))).status).toBe(
      422,
    );

    // No browser copy is needed to find a queued message after a Home restart.
    const manager_owner = owners[2];
    const target = manager_owner.link()!;
    const queued_id = 'queued-before-restart';
    const queued_body = JSON.stringify({
      conversation_id: target,
      content: [{ piece: 'text', text: 'keep these words' }],
      sender_label: 'You',
      mode: 'queue',
      sender_message_id: queued_id,
      notification_name: 'Wren',
    });
    const lookup = `/conversation/owner-sends/${queued_id}?owner_kind=manager&owner_id=${manager.id}`;
    // A phone's reply to a notification keeps its mark through the restart.
    const queued = await call(
      'POST',
      manager_owner.base + '/send',
      queued_body,
      MINIMUM_SUPPORTED_BUILD,
    );
    expect(queued).toEqual({
      status: 200,
      body: { conversation_id: target, fate: 'accepted', message_id: queued_id },
    });
    expect((await call('GET', lookup)).body).toEqual({
      outcome: {
        message_id: queued_id,
        conversation_id: target,
        outcome: 'pending',
        refusal_reason: null,
        refusal_code: null,
        reason: null,
        conversation_removed: false,
      },
    });
    // A real agent reports its session before a restart needs it.
    const holder = registry.child(target);
    await holder.emit(
      new VendorSessionCursorRebound({ vendor_session_cursor: 'manager-session' }),
      null,
    );
    await holder.flush_events();
    await registry.machine.core!.wait_until_quiescent();
    // A held message has no final answer yet, so none is stored.
    expect(
      database.read((sql) =>
        sql.get(
          "SELECT outcome,json_extract(payload,'$.notification_reply') AS notification_reply FROM messages WHERE message_id=?",
          [queued_id],
        ),
      ),
    ).toEqual({ outcome: null, notification_reply: '{"device_id":"phone","name":"Wren"}' });
    await server.close({ deadline: performance.now() / 1000 + 30 });
    server = undefined;
    server = await start();
    expect(await settled('manager', manager.id, queued_id)).toMatchObject({
      conversation_id: target,
      outcome: 'delivered',
    });
    expect(await call('POST', manager_owner.base + '/send', queued_body)).toEqual({
      status: 200,
      body: { conversation_id: target, fate: 'started' },
    });
    expect(prompts(queued_id)).toEqual([{ conversation_id: target, kind: 'prompt' }]);
    const recovered_payload = database.read((sql) =>
      sql.get<{ text: string; detail: string }>(
        `SELECT json_extract(payload, '$.text') AS text,
              json_extract(payload, '$.refusal_detail') AS detail
       FROM conversation_events WHERE json_extract(payload, '$.sender_message_id')=?`,
        [queued_id],
      ),
    );
    expect(recovered_payload).toEqual({
      text: 'keep these words',
      detail: null,
    });
    // A plain-HTTP sender gets its own ID and a known queue reason at acceptance.
    const named = { target: { kind: 'manager', id: manager.id }, message: 'named', mode: 'queue' };
    expect(
      await call('POST', '/messages/send', JSON.stringify({ ...named, message_id: 'named-send' })),
    ).toEqual({
      status: 200,
      body: {
        target: named.target,
        conversation_id: target,
        fate: 'accepted',
        message_id: 'named-send',
        queue_reason: 'requested',
      },
    });
    expect(
      database.read((sql) =>
        sql.get('SELECT 1 AS held FROM messages WHERE conversation_id=? AND message_id=?', [
          target,
          'named-send',
        ]),
      ),
    ).toEqual({ held: 1 });
    // The first request failed before selecting content. A lost response and later
    // reset cannot turn it into a first send with a configuration that now validates.
    const preflight_id = 'refused-before-destination';
    const preflight_body = JSON.stringify({
      ...JSON.parse(first_bodies.get('manager')!),
      sender_message_id: preflight_id,
      backend_key: 'claude',
    });
    const preflight_url = `/conversation/owner-sends/${preflight_id}?owner_kind=manager&owner_id=${manager.id}`;
    const preflight = await call('POST', manager_owner.base + '/send', preflight_body);
    expect(preflight.status).toBe(400);
    expect(JSON.stringify(preflight.body)).toContain('a conversation keeps its backend');
    expect((await call('POST', manager_owner.base + '/reset')).status).toBe(200);
    const failed = await call('GET', preflight_url);
    expect(failed.body.outcome).toEqual({
      message_id: preflight_id,
      conversation_id: null,
      refusal_code: null,
      conversation_removed: false,
      outcome: 'refused',
      // The stored outcome names the cause, not a backend write.
      refusal_reason: 'refused_before_acceptance',
      reason: 'a conversation keeps its backend; start a new conversation to use another one',
    });
    expect(await call('POST', manager_owner.base + '/send', preflight_body)).toEqual({
      status: 200,
      body: {
        conversation_id: null,
        fate: 'refused',
        refusal_reason: 'refused_before_acceptance',
        reason: 'a conversation keeps its backend; start a new conversation to use another one',
      },
    });
    expect(manager_owner.link()).toBeNull();
    expect(prompts(preflight_id)).toEqual([]);
    expect(failures.mock.calls.flat().join('\n')).not.toMatch(
      /unhandled|uncertain failure|HTTP 500/,
    );
  } finally {
    await server?.close({ deadline: performance.now() / 1000 + 30 });
    await registry.close();
  }
}, 20_000);
