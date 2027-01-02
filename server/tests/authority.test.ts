import { randomBytes } from 'node:crypto';
import { ingest_chats } from '../memory/chats.ts';
import { CHIEF, OWNER } from '../core/contracts.ts';
import { isAbove, searchesConversationsOf, type Target } from '../core/authority/service.ts';
import { start_script_identity } from '../agent_identity/scripts.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import {
  authenticate_launch_token,
  issue_launch_token,
  revoke_launch_tokens,
} from '../agent_identity/data.ts';
import { copyFileSync, readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { expect, test, vi } from 'vitest';
import Fastify from 'fastify';
import { createDatabase } from '../core/database/index.ts';
import { registerArea } from '../core/authority/register.ts';
import { decision_routes } from '../tickets/decision_routes.ts';
import { create_memory_routes, memory_files } from '../memory/routes.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import type { MemoryActivity } from '../memory/contracts.ts';
import { MemoryFolder } from '../memory/folder.ts';
import { Memory } from '../memory/memory.ts';
import { MemoryService } from '../memory/service.ts';
import { parts } from '../memory/transfers.ts';
import { monotonic_seconds } from '../lifecycle/configuration.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { install_request_lifetime } from '../core/http/lifetime.ts';
import { install_server_link } from '../server_link/http.ts';
import {
  MOVE_NUMBER_HEADER,
  SERVER_ID_HEADER,
  type ServerLocation,
} from '../server_link/contracts.ts';
import { installMiddleware } from '../core/http/middleware.ts';
import { install_earlier_headers } from '../core/http/renamed_headers.ts';
import { APP_ORIGINS } from '../shared/appAddress.ts';
import { loadConfig } from '../core/config.ts';
import { buildClock } from '../core/clock.ts';
import { send_message, sender_label } from '../message_delivery/service.ts';
import { PromptDeliveryStarted, type ConversationSystem } from '../conversation/contracts.ts';
import { run as run_cli } from '../cli/main.ts';
import { NEAR_DOOR } from '../connections/testing/near_door.ts';
import { PROTOCOL_VERSION } from '../execution_configuration.ts';
import type { GatewayOptions } from '../executor/machine/ipc/contracts.ts';
import { AgentGateway } from '../executor/machine/ipc/gateway.ts';
import * as ipc_client from '../executor/machine/ipc_client.ts';
import { MachineHttpClient } from '../executor/machine/transport/http.ts';

// The limit of one call through a machine is minutes. This makes a call that waits for its work fail soon.
vi.mock('../connections/configuration.ts', async (original) => ({
  ...(await original<typeof import('../connections/configuration.ts')>()),
  SERVICE_CALL_SECONDS: 3,
}));

// Risk: A new area can bypass rank admission or lose matched parameter names.
test('registered area applies rank admission for owner, Worker, Manager, and Chief', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'panels-authority-')),
    path = join(dir, 'db.sqlite');
  const setup = new BetterSqlite3(path);
  setup.exec(
    `CREATE TABLE recipient_lifecycles(recipient_kind TEXT,recipient_id TEXT,generation INTEGER,retiring INTEGER); CREATE TABLE managers(id TEXT PRIMARY KEY); CREATE TABLE tickets(id TEXT PRIMARY KEY,manager_id TEXT,conversation_id TEXT,field_values TEXT,pending_proposal TEXT,ceiling_holder TEXT DEFAULT '{"id":"owner","kind":"owner"}' NOT NULL,ceiling TEXT,proposal_id INTEGER DEFAULT 0 NOT NULL,stage TEXT,workflow_json TEXT,updated_at INTEGER,integrity_error_reason TEXT); CREATE TABLE ticket_conversations(conversation_id TEXT PRIMARY KEY,ticket_id TEXT); CREATE TABLE agents(agent_key TEXT PRIMARY KEY,conversation_id TEXT); CREATE TABLE conversation_events(conversation_id TEXT,sequence INTEGER,kind TEXT,payload TEXT,created_at INTEGER); CREATE TABLE agent_launch_tokens(token_hash TEXT PRIMARY KEY,conversation_id TEXT UNIQUE); INSERT INTO managers VALUES ('m'),('chief'); INSERT INTO managers VALUES ('other'); INSERT INTO tickets(id,manager_id,conversation_id) VALUES ('t','m','c_worker'); INSERT INTO agents VALUES ('manager_chief','c_chief'),('manager_m','c_manager'),('manager_other','c_other');`,
  );
  setup.exec('CREATE TABLE handoff_notices(recipient TEXT PRIMARY KEY)');
  setup.close();
  const db = createDatabase(path),
    app = Fastify();
  // `x-plan-actor` is the name that released homes and commands send.
  install_earlier_headers(app);
  installCompatibility(app);
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: path,
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_FAKE_NOW: '2026-11-11T10:00:00+00:00',
  });
  installMiddleware(app, config);
  const voice = {
    id: '12345678-1234-4234-8234-123456789abc',
    transcript: 'Um, blue.  Blue.\n\npassword = "Cloud9-example"',
  };
  const slug = 'voice-notes/blue';
  let saved = '';
  let voice_agent_waits: Promise<void> | undefined;
  const stored: string[] = [];
  const imports: string[] = [];
  let missing = false;
  /** What GBrain writes on the page: it joins the parts and reads the JSON. */
  const canvases: string[] = [];
  const canvas_texts = (chat: object) =>
    Object.values(
      (chat as { mapping: Record<string, { message: { content: Canvas } }> }).mapping,
    ).map(({ message: { content } }) => {
      const held = JSON.parse(content.text ?? content.parts!.join(''));
      return held.content ?? held.updates?.[0].replacement ?? JSON.stringify(held);
    });
  type Canvas = { text?: string; parts?: string[] };
  const export_body = {
    format: 'chatgpt',
    chats: ['Lanterns', 'Kites'].map((title) => ({
      id: title,
      title,
      mapping: { a: { message: { content: { parts: ['password = "Cloud9-example"'] } } } },
    })),
  };
  let memory_agent_is_there = true;
  let memory_activity: MemoryActivity = 'off';
  let ticket_without_memory = '';
  const memory_folder = new MemoryFolder(path);
  const memory = new MemoryService({
    folder: memory_folder,
    brain: {
      available: true,
      get activity() {
        return memory_activity;
      },
      programs_download: null,
      check_room: async () => {},
      run: async () => void (memory_activity = 'on'),
      stop: async () => void (memory_activity = 'off'),
      commands: async () => [],
      ingest_chats: (format, chats, preview) =>
        ingest_chats(
          {
            run: async (args) => {
              const path = args[2]!;
              expect(args).toEqual([
                'transcripts',
                'ingest',
                path,
                '--format',
                format,
                '--source-id',
                'default',
                '--json',
                ...(preview ? ['--dry-run'] : []),
              ]);
              const data = readFileSync(path, 'utf8');
              expect(data).not.toContain('Cloud9-example');
              const rows = JSON.parse(data) as { title?: string; name?: string }[];
              const slugs = rows.map((row) => 'conversations/' + (row.title ?? row.name));
              const found = slugs.filter((slug) => !slug.endsWith('Empty'));
              if (slugs[0] === 'conversations/Canvas') canvases.push(...canvas_texts(rows[0]!));
              imports.push((preview ? 'preview ' : 'save ') + slugs.join(','));
              if (slugs.includes('conversations/Damaged')) return { code: 1, err: '', out: '' };
              return {
                code: 0,
                err: '',
                out: JSON.stringify({
                  source_id: 'default',
                  files: [
                    {
                      path,
                      sessions: found.map((sessionId) => ({
                        sessionId: sessionId.replace('conversations/', ''),
                        statuses: [preview ? 'planned' : 'imported'],
                      })),
                    },
                  ],
                  pages: {
                    imported: preview ? 0 : found.length,
                    planned: preview ? found.length : 0,
                    skipped: 0,
                    pending: 0,
                    errored: 0,
                  },
                  redactions: 0,
                  slugsTouched: preview ? [] : found,
                }),
              };
            },
          },
          memory_folder.temporary,
          format,
          chats,
          preview,
        ),
      use_for_learning: async (name, input) => {
        const target = (input as { slug?: string }).slug;
        if (target?.startsWith('conversations/')) {
          imports.push('read ' + target);
          return {
            is_error: missing,
            text: missing
              ? 'page_not_found'
              : JSON.stringify({ slug: target, content: 'Invented words' }),
            notices: [],
          };
        }
        if (target?.startsWith('media/'))
          return {
            is_error: false,
            text: JSON.stringify({
              ...{ slug: target, revision: 'r' },
              content: `[Original](/files/memory/${target}/${'a'.repeat(64)}.png) Withheld: ${'c'.repeat(64)}.png`,
            }),
            notices: [],
          };
        if (name === 'edit_page') {
          const [edit] = (input as { edits: { old_text: string; new_text: string }[] }).edits;
          saved = saved.replace(edit!.old_text, () => edit!.new_text);
        }
        return {
          is_error: false,
          text:
            target === slug && saved
              ? JSON.stringify({ content: saved, slug, revision: 'r' })
              : name,
          notices: [],
        };
      },
      read_media: async () => ({ text: '', pictures: 0 }),
      remove_picture: async () => {},
      index_picture: async () => {},
      store_file: async (path, target) => {
        expect(saved).toContain('voice-' + voice.id);
        expect(target).toBe(slug);
        stored.push(readFileSync(path, 'utf8'));
        mkdirSync(join(memory_folder.files, target), { recursive: true });
        copyFileSync(path, join(memory_folder.files, target, basename(path)));
      },
      use: async (name, input) =>
        name === 'get_page' && (input as { slug: string }).slug === 'books/gone'
          ? { is_error: true, text: 'page_not_found', notices: [] }
          : name === 'get_page' && (input as { slug: string }).slug === 'books/atlas'
            ? {
                is_error: false,
                text: JSON.stringify({
                  content: '## Atlas\n\n- **Mac/iPhone** 24/7\n- [Facts](https://example.org/a/b)',
                }),
                notices: [],
              }
            : name === 'get_page' &&
                /^(?:media|voice-notes)\//.test((input as { slug: string }).slug)
              ? {
                  is_error: (input as { slug: string }).slug === 'media/' + 'b'.repeat(64),
                  text: JSON.stringify(input),
                  notices: [],
                }
              : { is_error: false, text: name, notices: [] },
      bring: async () => null,
      night: async () => null,
      read: async () => {},
      try_again: async () => {},
      tokens: async () => null,
      check_links: async () => [],
      is_archived: () => false,
      registered_sources: async () => [],
      archive: async () => {},
      read_mac: async () => {},
      claims: async () => [],
      judge: async () => true,
    },
    mac: { close: () => {}, open: (_source, _read, work) => work({ port: 1, key: '' }) },
    agents: {
      options: async () =>
        memory_agent_is_there
          ? [
              {
                backend_key: parse_backend_instance_id('claude'),
                label: 'Claude',
                accounts: [
                  {
                    account_id: 'claude',
                    name: 'Personal',
                    is_default: true,
                    models: [],
                    signed_out: false,
                    newest_small_model: 'small',
                    newest_middle_model: 'middle',
                  },
                ],
                signed_out: false,
                models: [],
                keeps_the_memory: true,
                newest_small_model: 'small',
                newest_middle_model: 'middle',
              },
            ]
          : [],
      models: async () =>
        memory_agent_is_there
          ? {
              models: {
                small: { name: 'small', program: null },
                middle: { name: 'middle', program: null },
                small_model_takes_facts: true,
              },
              problem: null,
            }
          : { models: null, problem: { kind: 'no_model' } },
      check: async () => null,
      did_not_answer: () => ({ kind: 'did_not_answer', agent_label: 'First' }),
      in_use: () => '',
      accounts: () => [{ account_id: 'claude', name: 'Personal', is_default: true }],
      times_used_up: 0,
      waits_for_room: async () => false,
      start: async () => ({ address: '', key: '' }),
      stop: async () => {},
      run: async (_, work) => {
        await voice_agent_waits;
        expect(work.uses_memory).toBe(true);
        expect(work.text).toContain('voice-note-ingest/hardening.md');
        expect(work.text).not.toContain('Cloud9-example');
        const text = JSON.parse(work.text.split('Transcript as a JSON string: ').at(-1)!);
        expect(['Um, blue.  Blue.', 'Um, blue.  Blue.\n\npassword = [secret removed]']).toContain(
          text,
        );
        saved =
          'source_id: voice-' +
          voice.id +
          '\n> ' +
          text.replaceAll('\n', '\n> ').replace('> \n', '>\n');
        return { text: JSON.stringify({ slug }), input_tokens: 0, output_tokens: 0 };
      },
    },
    agent_tokens: { add: () => {}, totals: () => ({ day: 0, week: 0, month: 0, quarter: 0 }) },
    search: {
      refused: false,
      check: async () => {},
      start: async ({ service }) => ({ service, key: '', address: '' }),
      stop: async () => {},
    },
    agents_work: () => false,
    works_without: ({ id }) => id === ticket_without_memory,
    working_text: () => null,
    reads_conversations_of: (caller, id) =>
      db.read((sql) => searchesConversationsOf(sql, caller, id)),
    now: () => new Date(),
    announce: () => {},
    save_waiting_claims: () => {},
  });
  const admitted = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  registerArea(
    app,
    {
      prefix: '/api',
      routes: async (scope, services) => {
        scope.patch<{ Body: { manager?: { id: string } } }>(
          '/tickets/:ticket_id',
          async (request) => {
            const principal = services.identity(request).principal;
            const next = request.body?.manager?.id;
            if (next) {
              services.database.write((tx) =>
                tx.run("UPDATE tickets SET manager_id=? WHERE id='t'", [next]),
              );
              for (const recipient of [principal.id, next]) {
                await Promise.resolve();
                services.database.write((tx) =>
                  tx.run('INSERT INTO handoff_notices VALUES (?)', [recipient]),
                );
              }
            }
            return { principal };
          },
        );
        // Stop between the HTTP check and the write; a completed handoff must win.
        scope.post('/tickets/:ticket_id/backlog', async () => {
          admitted.resolve();
          await resume.promise;
          return services.database.write((tx) =>
            tx.run("UPDATE tickets SET updated_at=9 WHERE id='t'"),
          );
        });
        scope.post('/conversation/conversations/:conversation_id/interrupt', async () => ({
          ok: true,
        }));
        scope.post('/projects', async () => ({ ok: true }));
        scope.post('/review-skips', async () => ({ ok: true }));
        scope.post('/review-skips/move-cards', async () => ({ ok: true }));
        scope.post('/review-skips/order-cards', async () => ({ ok: true }));
        scope.post('/worker-types', async () => ({ ok: true }));
        scope.delete('/worker-types/:worker_type', async () => ({ ok: true }));
        scope.patch('/skills/:name', async () => ({ ok: true }));
        scope.get('/identity-proof', async (request) => services.identity(request));
        scope.post('/measures/read', async () => ({ ok: true }));
        scope.post('/datasets/read', async () => ({ ok: true }));
        scope.post('/messages/send', async (request) => services.identity(request));
        scope.get('/updates/identity-proof', async (request) => services.identity(request));
        await scope.register(decision_routes, services);
        await scope.register(
          create_memory_routes(
            new Memory(
              memory,
              {
                start: () => {},
                close: async () => {},
                try_again: () => {},
                agents_changed: () => {},
                view: () => ({ waiting: 0, set_aside: 0 }),
                not_used: () => [],
                read_note: async () => {
                  throw new Error('No work');
                },
                save_note: async () => {},
              },
              {
                read: () => {
                  throw new Error('No text');
                },
                change: () => {},
              },
            ),
          ),
          services,
        );
      },
    },
    { database: db, config, clock: buildClock(config) },
  );
  registerArea(
    app,
    { prefix: '', routes: memory_files(memory) },
    { database: db, config, clock: buildClock(config) },
  );
  const chiefHeaders = launch_headers(db, 'c_chief');
  const managerHeaders = launch_headers(db, 'c_manager');
  const workerHeaders = launch_headers(db, 'c_worker');
  const otherHeaders = launch_headers(db, 'c_other');
  try {
    const targets: Record<Target['kind'], Target> = {
      ticket: { kind: 'ticket', id: 't' },
      manager: { kind: 'manager', id: 'm' },
      chief: { kind: 'chief', id: 'chief' },
      panels: { kind: 'panels', id: 'panels' },
      work: { kind: 'work', owner: { kind: 'ticket', id: 't' } },
      author: { kind: 'author', author: { kind: 'ticket', id: 't' } },
      review: { kind: 'review', id: 't' },
    };
    for (const caller of [CHIEF, OWNER])
      for (const target of Object.values(targets))
        expect(db.read((sql) => isAbove(sql, caller, target))).toBe(target.kind !== 'author');
    for (const headers of [chiefHeaders, managerHeaders, otherHeaders, workerHeaders]) {
      const response = await app.inject({
        method: 'POST',
        url: '/api/conversation/conversations/c_worker/interrupt',
        headers,
      });
      expect(response.statusCode).toBe(
        headers === otherHeaders || headers === workerHeaders ? 400 : 200,
      );
    }
    // Risk: a Manager that may save a Worker type can also remove one or edit a skill, or a Worker
    // can save one.
    for (const [method, url, headers, status] of [
      ['POST', '/api/worker-types', managerHeaders, 200],
      ['POST', '/api/worker-types', chiefHeaders, 200],
      ['POST', '/api/worker-types', workerHeaders, 400],
      ['DELETE', '/api/worker-types/coding', managerHeaders, 400],
      ['DELETE', '/api/worker-types/coding', chiefHeaders, 200],
      ['PATCH', '/api/skills/panels-worker', managerHeaders, 400],
      ['POST', '/api/review-skips/move-cards', managerHeaders, 400],
      ['POST', '/api/review-skips/move-cards', chiefHeaders, 200],
      ['POST', '/api/review-skips/order-cards', managerHeaders, 400],
      ['POST', '/api/review-skips/order-cards', chiefHeaders, 200],
    ] as const)
      expect((await app.inject({ method, url, headers })).statusCode, `${method} ${url}`).toBe(
        status,
      );
    // Risk: the rule refuses every agent the commands of the memory, or lets a Worker or a Manager
    // change its settings.
    // Risk: an agent of the memory that is gone stops all searches, or holds the memory on.
    const choices = {
      enabled: true,
      only_my_taste: false,
      notes_model: { backend_key: 'claude', model_id: null },
      memory_model: { backend_key: 'claude', model_id: null },
      days_between_nights: 1,
      time_zone: 'UTC',
      brings_at_start: true,
      brings_with_messages: true,
      suggests_claims: false,
      publish_skills: true,
      publish_advisor: true,
      setup_step: null,
    };
    const change_memory = async (change: Partial<typeof choices>) => {
      const payload = { ...choices, ...change };
      const { statusCode } = await app.inject({ method: 'PUT', url: '/api/memory', payload });
      await memory.settled();
      const { activity, problem } = (await app.inject('/api/memory')).json();
      return { statusCode, activity, problem };
    };
    expect(await change_memory({})).toEqual({ statusCode: 200, activity: 'on', problem: null });
    expect((await app.inject('/api/memory')).json().chat_exports).toEqual({
      mapping: { label: 'ChatGPT', format: 'chatgpt' },
      chat_messages: { label: 'Claude', format: 'claude-export' },
    });
    const sent = await app.inject({ method: 'POST', url: '/api/memory/voice', payload: voice });
    expect(sent.json()).toEqual({ slug });
    expect(stored).toEqual([]);
    memory_folder.make();
    const clean = 'Um, blue.  Blue.';
    const save_recording = async (original: string, transcript: string) =>
      (
        await app.inject({
          method: 'POST',
          url: '/api/memory/voice',
          payload: {
            ...voice,
            transcript,
            recording: {
              original,
              media_type: 'audio/webm',
              audio: Buffer.from('pretend sound').toString('base64'),
            },
          },
        })
      ).json();
    expect((await save_recording(voice.transcript, clean)).audioMessage).toContain('password');
    expect((await save_recording(clean, voice.transcript)).audioMessage).toContain('password');
    expect(stored).toEqual([]);
    const { audioPath } = await save_recording(clean, clean);
    expect(audioPath).toMatch(/\.webm$/);
    expect(stored).toEqual(['pretend sound']);
    // Risk: the page does not link the recording, and then nobody can open it.
    expect((await app.inject(audioPath)).body).toBe('pretend sound');
    const chats = async (payload: object) =>
      app.inject({ method: 'POST', url: '/api/memory/chats', payload });
    // Risk: one damaged or empty chat stops the others, or the page names the wrong one.
    const [good, other] = export_body.chats;
    const chat_named = (id: string) => ({ ...good, id, title: id });
    const mixed = [good, chat_named('Empty'), chat_named('Damaged'), other];
    const plan = (await chats({ ...export_body, chats: mixed })).json();
    expect(plan).toEqual({ pages: 2, unchanged: 0, secrets: 4, unreadable: [1, 2] });
    expect(imports.every((one) => one.startsWith('preview '))).toBe(true);
    // Risk: the JSON of a canvas document hides a password, or loses its other words.
    const words =
      'Plan\nPassword is Harbor7-lantern\nThe password is "Quiet8-meadow"\nThe "last" line';
    const create = JSON.stringify({ name: 'Garden', content: words });
    const canvas_message = (recipient: string, content: Canvas) => ({
      message: { recipient: 'canmore.' + recipient, content },
    });
    const canvas = {
      id: 'Canvas',
      title: 'Canvas',
      mapping: {
        a: canvas_message('create_textdoc', { parts: [create.slice(0, 50), create.slice(50)] }),
        b: canvas_message('create_textdoc', { text: create }),
        c: canvas_message('update_textdoc', {
          text: JSON.stringify({ updates: [{ pattern: '.*', replacement: words }] }),
        }),
      },
    };
    expect((await chats({ ...export_body, chats: [canvas] })).json().secrets).toBe(1);
    expect(canvases).toEqual(
      Array(3).fill(
        'Plan\nPassword is [secret removed]\nThe password is "[secret removed]"\nThe "last" line',
      ),
    );
    // Risk: a value loses the key that marks it as a secret.
    const keyed = (wifi: string, api: string) =>
      JSON.stringify({ 'wifi pw': wifi, 'my api key': api, lamps: 'Twelve red ones' });
    const settings = keyed('Quiet8-meadow', 'abcd1234efgh');
    const file = JSON.stringify({ name: 'Settings', type: 'code/json', content: settings });
    canvases.length = 0;
    for (const message of [
      canvas_message('create_textdoc', { text: file }),
      {
        message: { recipient: 'all', content: { parts: [JSON.stringify({ content: settings })] } },
      },
      { message: { recipient: 'all', content: { parts: [settings] } } },
    ]) {
      const chat = { ...canvas, mapping: { a: message } };
      expect((await chats({ ...export_body, chats: [chat] })).json().secrets).toBe(1);
    }
    const hidden = keyed('[secret removed]', '[secret removed]');
    expect(canvases).toEqual([hidden, hidden, hidden]);
    const damaged = [chat_named('Damaged'), chat_named('Damaged')];
    expect((await chats({ ...export_body, chats: damaged })).statusCode).toBe(400);
    missing = true;
    expect((await chats({ ...export_body, save: true })).statusCode).toBe(400);
    missing = false;
    expect((await chats({ ...export_body, save: true })).json()).toMatchObject({
      pages: 2,
      unreadable: [],
    });
    expect(imports.slice(-2)).toEqual([
      'save conversations/Lanterns,conversations/Kites',
      'read conversations/Lanterns',
    ]);
    const claude = {
      format: 'claude-export',
      chats: [{ name: 'Orchard', chat_messages: [{ sender: 'human', text: 'Pear trees' }] }],
      save: true,
    };
    expect((await chats(claude)).json()).toMatchObject({ pages: 1, secrets: 0 });
    for (const letter of ['a', 'b']) {
      const id = letter.repeat(64),
        root = join(memory_folder.files, 'media', id);
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, id + '.png'), 'red umbrella');
      const file = await app.inject({
        url: '/files/memory/media/' + id + '/' + id + '.png?panels_file_part=0',
        headers: workerHeaders,
      });
      if (letter === 'a') {
        expect(file.statusCode).toBe(200);
        expect(Buffer.from(file.json().base64, 'base64').toString()).toBe('red umbrella');
      } else expect(file.statusCode).toBe(404);
    }
    // The page is there, and it names this file, but it does not link it.
    const withheld = 'media/' + 'a'.repeat(64) + '/' + 'c'.repeat(64) + '.png';
    writeFileSync(join(memory_folder.files, withheld), 'a password');
    const unlinked = await app.inject({ url: '/files/memory/' + withheld, headers: workerHeaders });
    expect(unlinked.statusCode).toBe(404);
    memory_agent_is_there = false;
    expect(await change_memory({ only_my_taste: true })).toMatchObject({
      statusCode: 200,
      activity: 'on',
      problem: { kind: 'no_model' },
    });
    expect((await app.inject('/api/memory/current-page?slug=books%2Fgone')).json()).toEqual({
      text: 'This page no longer exists.',
    });
    for (const [headers, allowed] of [
      [workerHeaders, true],
      [managerHeaders, true],
      [chiefHeaders, true],
      [{ authorization: 'Bearer invalid' }, false],
    ] as const) {
      const page = await app.inject({
        url: '/api/memory/current-page?slug=books%2Fatlas',
        headers,
      });
      expect(page.statusCode).toBe(allowed ? 200 : 400);
      if (allowed)
        expect(page.json()).toEqual({
          text: '## Atlas\n\n- **Mac/iPhone** 24/7\n- [Facts](https://example.org/a/b)',
        });
      for (const name of ['get_page', 'put_page']) {
        const url = `/api/memory/commands/${name}`;
        const answer = await app.inject({ method: 'POST', url, headers, payload: { slug: 'a' } });
        expect(answer.statusCode).toBe(allowed ? 200 : 400);
        if (allowed)
          expect(answer.json()).toEqual({
            is_error: false,
            text: name,
            notices: [],
          });
      }
      for (const [method, url] of [
        ['PUT', '/api/memory'],
        ['POST', '/api/memory/search-key'],
        ['POST', '/api/memory/voice'],
        ['POST', '/api/memory/chats'],
        ['POST', '/api/memory/try-again'],
        ['POST', '/api/memory/past-work/example/add'],
        ['POST', '/api/memory/past-work/example/undo'],
        ['GET', '/api/memory/learning/not-used'],
        ['GET', '/api/memory/working-text'],
        ['PUT', '/api/memory/working-text'],
        ['POST', '/api/memory/claims/judge'],
      ] as const) {
        if (headers === chiefHeaders && !/working-text|claims|past-work/.test(url)) continue;
        const refused = await app.inject({
          method,
          url,
          headers,
          ...(method !== 'GET' && {
            payload: url.endsWith('/chats')
              ? export_body
              : url.endsWith('/voice')
                ? voice
                : url.endsWith('judge')
                  ? { claims: [7], accepted: true }
                  : url.endsWith('working-text')
                    ? { locked: true }
                    : url.endsWith('search-key')
                      ? { service: 'voyage', key: 'invented' }
                      : choices,
          }),
        });
        expect(refused.json().error.code).toBe('agent_forbidden');
      }
    }
    // Risk: The Boss cannot change the settings of the memory, or chooses what it reads.
    const by_the_boss = async (method: 'GET' | 'POST' | 'PUT', path: string, payload?: object) => {
      const url = `/api/memory${path}`;
      const answer = await app.inject({ method, url, headers: chiefHeaders, payload });
      await memory.settled();
      return answer.statusCode;
    };
    expect(await by_the_boss('PUT', '', { enabled: false })).toBe(200);
    expect(memory_activity).toBe('off');
    expect(await by_the_boss('PUT', '', { enabled: true })).toBe(200);
    expect(memory_activity).toBe('on');
    expect(await by_the_boss('PUT', '', { days_between_nights: 7 })).toBe(200);
    expect(memory_folder.read_choices()).toMatchObject({
      enabled: true,
      days_between_nights: 7,
      only_my_taste: true,
    });
    const search_key = { service: 'voyage', key: 'invented' };
    expect(await by_the_boss('POST', '/search-key', search_key)).toBe(200);
    expect(memory_folder.read_state()?.search_key).toEqual(search_key);
    // A command sends its chats and its audio in parts, because the machine carries at most one MiB.
    memory_agent_is_there = true;
    expect(await by_the_boss('PUT', '', { enabled: true })).toBe(200);
    const long_chats = {
      ...export_body,
      chats: [{ ...export_body.chats[0], noise: randomBytes(500_000).toString('hex') }],
    };
    const pieces = [...parts({ chats: JSON.stringify(long_chats) })];
    expect(pieces.length).toBeGreaterThan(1);
    const send_part = (payload: object, headers = chiefHeaders) =>
      app.inject({ method: 'POST', url: '/api/memory/parts', headers, payload });
    expect((await send_part(pieces[0]!, managerHeaders)).json().error.code).toBe('agent_forbidden');
    let last;
    for (const piece of pieces) last = await send_part(piece);
    const url = `/api/memory/parts/${last!.json().work}`;
    const result_for = async (headers: typeof chiefHeaders) =>
      (await app.inject({ url, headers })).json();
    expect((await result_for(managerHeaders)).error.code).toBe('agent_forbidden');
    // A machine repeats a read whose answer was lost.
    for (const _ of [1, 2])
      expect((await result_for(chiefHeaders)).result).toMatchObject({ pages: 1, unreadable: [] });
    for (const wrong of [{ voice: '{}' }, { chats: '{"chats":[]}' }, { other: '{}' }] as Record<
      string,
      string
    >[])
      for (const piece of parts(wrong)) expect((await send_part(piece)).statusCode).toBe(400);
    // Risk: a voice note that takes longer than one call through a machine loses its result.
    const call_ended = Promise.withResolvers<void>();
    voice_agent_waits = call_ended.promise;
    // The home end of a machine: it gives each request to the server as The Boss.
    const home = Fastify();
    home.post<{ Body: { path: string; body?: object } }>('/*', async (request, reply) => {
      const { path: url, body: payload } = request.body;
      const method = payload ? 'POST' : 'GET';
      const answer = await app.inject({ method, url, headers: chiefHeaders, payload });
      return reply.code(answer.statusCode).send(answer.json());
    });
    await home.listen({ path: join(dir, 'home.sock') });
    const client = new MachineHttpClient(join(dir, 'home.sock'), 'machine', {
      application_revision: 'a'.repeat(40),
      protocol_version: PROTOCOL_VERSION,
      spool_format_version: 5,
      executor_incarnation: 'inc',
      connection_generation: 0,
    });
    const gateway = new AgentGateway({
      connections: NEAR_DOOR,
      runner: {
        authenticate: () => ({
          reference: { executor_incarnation: 'inc', child_id: 'child', conversation_id: 'c_chief' },
          active_turn: null,
          owner: CHIEF,
        }),
        admission_stopped: false,
      } as unknown as GatewayOptions['runner'],
      outbox: {} as GatewayOptions['outbox'],
      presence: {} as GatewayOptions['presence'],
      client,
      request_exit() {},
      async settle_catalogs() {},
      on_failure: (error) => {
        throw error;
      },
    });
    const ipc = vi.spyOn(ipc_client, 'request').mockImplementation(async (operation, payload) => {
      const request = { operation, payload, child_id: 'child', capability: 'capability' };
      const answer = await gateway.handle({ request_id: 'command', ...request });
      if (operation === 'write') call_ended.resolve();
      return answer;
    });
    try {
      const args = ['memory', 'voice', '--note-id', voice.id, '--message', voice.transcript];
      const noted = await run_cli(args, {
        REGULAR_STAFF_ACTOR: 'chief',
        REGULAR_STAFF_EXECUTOR_ROOT: dir,
      });
      expect(noted).toMatchObject({ exit_code: 0, stdout: `Saved in ${slug}.\n` });
    } finally {
      ipc.mockRestore();
      await client.stop({ deadline: monotonic_seconds() + 5 });
      await home.close();
    }
    for (const path of ['/try-again', '/learning/try-again'])
      expect(await by_the_boss('POST', path), path).toBe(200);
    expect(await by_the_boss('GET', '/learning/not-used')).toBe(200);
    // Risk: the memory and the search of Regular Staff open different conversations.
    const original_of = async (slug: string) =>
      Promise.all(
        [workerHeaders, otherHeaders, managerHeaders, chiefHeaders].map(async (headers) => {
          const url = '/api/memory/commands/get_raw_data';
          return (await app.inject({ method: 'POST', url, headers, payload: { slug } })).statusCode;
        }),
      );
    expect(await original_of('sources/notes/2026-03-01-t')).toEqual([400, 400, 200, 200]);
    expect(await original_of('sources/notes/2026-03-01-m')).toEqual([400, 400, 200, 200]);
    expect(await original_of('sources/notes/2026-03-01-chief')).toEqual([400, 400, 400, 200]);
    expect(await original_of('people/anna')).toEqual([200, 200, 200, 200]);
    // Risk: a Ticket that works without the memory can still look things up.
    ticket_without_memory = 't';
    const without_memory = await app.inject({
      method: 'POST',
      url: '/api/memory/commands/search',
      headers: workerHeaders,
      payload: { query: 'a' },
    });
    expect(without_memory.json().error.code).toBe('memory_off');
    expect(memory_folder.read_choices()?.only_my_taste).toBe(true);
    expect(await change_memory({ enabled: false })).toEqual({
      statusCode: 200,
      activity: 'off',
      problem: null,
    });
    const owner = await app.inject({
      method: 'PATCH',
      url: '/api/tickets/t',
      payload: { title: 'new' },
    });
    expect(owner.statusCode).toBe(200);
    const chief = await app.inject({
      method: 'PATCH',
      url: '/api/tickets/t',
      headers: chiefHeaders,
      payload: { title: 'new' },
    });
    expect(chief.statusCode).toBe(200);
    const manager = await app.inject({
      method: 'PATCH',
      url: '/api/tickets/t',
      headers: managerHeaders,
      payload: { title: 'new' },
    });
    expect(manager.statusCode).toBe(200);
    const worker = await app.inject({
      method: 'PATCH',
      url: '/api/tickets/t',
      headers: workerHeaders,
      payload: { recap: 'mine' },
    });
    expect(worker.statusCode).toBe(200);
    const float_revision = await app.inject({
      method: 'POST',
      url: '/api/tickets/t/decision-operations/numeric',
      headers: { 'content-type': 'application/json' },
      payload: '{"decision":"approve","field":"brief","proposal_id":1.0}',
    });
    expect(float_revision.statusCode).toBe(400);
    expect(float_revision.json().error.message).toBe('proposal_id must be a positive integer');
    const denied = await app.inject({
      method: 'PATCH',
      url: '/api/tickets/t',
      headers: workerHeaders,
      payload: { title: 'new' },
    });
    expect(denied.statusCode).toBe(400);
    expect(denied.json()).toEqual({
      error: {
        code: 'agent_forbidden',
        message: 'this principal does not stand above what it asked to act on',
        detail: {
          actor: 'worker',
          principal_kind: 'ticket',
          principal_id: 't',
          target_kind: 'ticket',
          target_id: 't',
          target_fields: [],
        },
      },
    });
    expect(
      (
        await app.inject({
          method: 'PATCH',
          url: '/api/tickets/t',
          headers: otherHeaders,
          payload: { title: 'new' },
        })
      ).statusCode,
    ).toBe(400);
    const delayed = app
      .inject({
        method: 'POST',
        url: '/api/tickets/t/backlog',
        headers: managerHeaders,
        payload: {},
      })
      .then((response) => response.json());
    await admitted.promise;
    const handoff = await app.inject({
      method: 'PATCH',
      url: '/api/tickets/t',
      headers: managerHeaders,
      payload: { manager: { kind: 'manager', id: 'other' } },
    });
    resume.resolve();
    expect(handoff.statusCode, handoff.body).toBe(200);
    expect(
      db.read((sql) => sql.all('SELECT recipient FROM handoff_notices ORDER BY recipient')),
    ).toEqual([{ recipient: 'm' }, { recipient: 'other' }]);
    expect((await delayed).error.code).toBe('agent_forbidden');
    expect(db.read((sql) => sql.get("SELECT updated_at FROM tickets WHERE id='t'"))).toEqual({
      updated_at: null,
    });
    db.write((tx) => tx.run("UPDATE tickets SET manager_id='m' WHERE id='t'"));
    // Two scripts can overlap the agent. Ending one must retire only its own access.
    const run = () => start_script_identity({ home: db, principal: CHIEF });
    const first = run(),
      second = run();
    const write = async (headers: Record<string, string>) =>
      (await app.inject({ method: 'POST', url: '/api/review-skips/order-cards', headers }))
        .statusCode;
    const script = (run: ReturnType<typeof start_script_identity>) =>
      write({ authorization: 'Bearer ' + run.environment.REGULAR_STAFF_LAUNCH_TOKEN });
    try {
      expect(await script(first)).toBe(200);
      first.close();
      expect(await script(first)).not.toBe(200);
      expect(await script(second)).toBe(200);
      expect(await write(chiefHeaders)).toBe(200);
    } finally {
      first.close();
      second.close();
    }
    // Credential rotation must revoke, and current associations must govern authority.
    const original = chiefHeaders.authorization.slice('Bearer '.length);
    expect(
      db.read((sql) =>
        sql.get<{ token_hash: string }>(
          'SELECT token_hash FROM agent_launch_tokens WHERE conversation_id=?',
          ['c_chief'],
        ),
      )?.token_hash,
    ).not.toBe(original);
    const replacement = issue_launch_token(db, 'c_chief');
    expect(db.read((sql) => authenticate_launch_token(sql, original))).toBeNull();
    expect(db.read((sql) => authenticate_launch_token(sql, replacement))?.principal.kind).toBe(
      'chief',
    );
    db.write((sql) =>
      sql.run("UPDATE agents SET conversation_id='detached' WHERE agent_key='manager_chief'"),
    );
    expect(db.read((sql) => authenticate_launch_token(sql, replacement))).toBeNull();
    expect(() => issue_launch_token(db, 'c_chief')).toThrow(
      'conversation has no current agent identity',
    );
    revoke_launch_tokens(db, 'c_chief');
    expect(
      db.read((sql) =>
        sql.get('SELECT 1 FROM agent_launch_tokens WHERE conversation_id=?', ['c_chief']),
      ),
    ).toBeUndefined();
    for (const headers of [
      { 'x-plan-actor': 'chief' },
      { 'x-regular-staff-actor': 'chief' },
      { authorization: 'Bearer invalid' },
      { authorization: 'Basic invalid' },
    ]) {
      const response = await app.inject({
        method: 'PATCH',
        url: '/api/tickets/t',
        headers,
        payload: {},
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('agent_forbidden');
    }
    config.trusted_ingress_provider = 'tailscale';
    config.trusted_ingress_allowed_login = 'owner@example.test';
    config.trusted_ingress_canonical_origin = 'https://panels.example';
    const unidentified = { kind: 'unidentified' as const, id: 'unidentified' };
    const context = { principal: unidentified, conversationId: null };
    expect(sender_label(context)).toBe('External sender');
    const conversations = {} as ConversationSystem;
    await expect(
      send_message(
        conversations,
        db,
        buildClock(config),
        context,
        { kind: 'owner', id: 'owner' },
        'Help',
      ),
    ).rejects.toMatchObject({ code: 'validation', message: 'unsupported message principal kind' });
    const chief_recipient = { kind: 'chief' as const, id: 'chief' };
    const prior = {
      recipient: chief_recipient,
      conversation_id: null,
      fate: new PromptDeliveryStarted(),
    };
    expect(
      await send_message(
        conversations,
        db,
        buildClock(config),
        context,
        chief_recipient,
        'Help',
        'queue',
        {
          admission: { preflight: async () => prior, finish() {}, abort_before_dispatch() {} },
        },
      ),
    ).toBe(prior);
    expect((await app.inject('/api/identity-proof')).json().principal).toEqual(unidentified);
    const refused = await app.inject({ method: 'POST', url: '/api/projects', payload: {} });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error.code).toBe('agent_forbidden');
    for (const url of ['/api/measures/read', '/api/datasets/read'])
      expect((await app.inject({ method: 'POST', url, payload: {} })).statusCode).toBe(200);
    const chief_message = await app.inject({
      method: 'POST',
      url: '/api/messages/send',
      payload: { target: { kind: 'chief', id: 'chief' }, message: 'Help' },
    });
    expect(chief_message.statusCode).toBe(200);
    expect(chief_message.json().principal).toEqual(unidentified);
    // Risk: Tailscale Serve also reaches loopback, and it names no login for some senders. A
    // request that it passed on must not count as a program on this machine.
    const passed_on = { 'x-forwarded-for': '100.64.0.9' };
    const requests = [
      { url: '/api/identity-proof' },
      { method: 'PATCH' as const, url: '/api/tickets/t', payload: {} },
      {
        method: 'POST' as const,
        url: '/api/messages/send',
        payload: { target: { kind: 'chief', id: 'chief' }, message: 'Help' },
      },
    ];
    for (const request of requests) {
      for (const headers of [
        passed_on,
        { 'x-forwarded-host': 'panels.example' },
        { forwarded: 'for=100.64.0.9' },
        { ...managerHeaders, ...passed_on },
      ])
        expect((await app.inject({ ...request, headers })).statusCode).toBe(403);
      const owner = { ...passed_on, 'tailscale-user-login': 'owner@example.test' };
      expect((await app.inject({ ...request, headers: owner })).statusCode).toBe(200);
    }
    const foreign_message = await app.inject({
      method: 'POST',
      url: '/api/messages/send',
      payload: { target: { kind: 'ticket', id: 't' }, message: 'Help' },
    });
    expect(foreign_message.statusCode).toBe(400);
    expect(foreign_message.json().error.code).toBe('agent_forbidden');
    const malformed = {
      method: 'POST' as const,
      url: '/api/messages/send',
      headers: { 'content-type': 'application/json' },
      payload: '{',
    };
    expect((await app.inject(malformed)).json().error.code).toBe('agent_forbidden');
    const authenticated_malformed = await app.inject({
      ...malformed,
      headers: { ...malformed.headers, ...managerHeaders },
    });
    expect(authenticated_malformed.statusCode).toBe(422);
    expect(authenticated_malformed.json().detail[0].type).toBe('json_invalid');
    const invalid_malformed = await app.inject({
      ...malformed,
      headers: { ...malformed.headers, authorization: 'Bearer invalid' },
    });
    expect(invalid_malformed.statusCode).toBe(400);
    expect(invalid_malformed.json().error.code).toBe('agent_forbidden');
    const named = await app.inject({
      url: '/api/identity-proof',
      headers: {
        ...managerHeaders,
        'x-plan-actor': 'chief',
        'x-plan-conversation-id': 'spoofed',
      },
    });
    const not_known = { kind: 'not_known' };
    const first_person = { kind: 'person', id: 'owner' };
    expect(named.json()).toEqual({
      principal: { kind: 'manager', id: 'm' },
      conversationId: 'c_manager',
      who: { kind: 'agent', agent: { kind: 'manager', id: 'm' }, conversation_id: 'c_manager' },
      for_whom: null,
    });
    // Messages that go out together each have a prompt, and only one of these is from the User.
    const say = (sequence: number, kind: string, sender?: string) =>
      db.write((tx) =>
        tx.run('INSERT INTO conversation_events VALUES (?,?,?,?,0)', [
          'c_manager',
          sequence,
          kind,
          JSON.stringify({ sender: sender && { kind: sender, id: sender } }),
        ]),
      );
    const for_whom = async () =>
      (await app.inject({ url: '/api/identity-proof', headers: managerHeaders })).json().for_whom;
    say(1, 'prompt', 'owner');
    say(2, 'prompt', 'chief');
    expect(await for_whom()).toEqual(first_person);
    say(3, 'turn_ended');
    expect(await for_whom()).toEqual(first_person);
    say(4, 'prompt', 'chief');
    expect(await for_whom()).toBeNull();
    const owner_headers = {
      'tailscale-user-login': 'owner@example.test',
      'x-plan-actor': 'manager',
      'x-plan-manager-id': 'm',
      'x-plan-conversation-id': 'spoofed',
    };
    const trusted_owner = await app.inject({ url: '/api/identity-proof', headers: owner_headers });
    expect(trusted_owner.json()).toEqual({
      principal: { kind: 'owner', id: 'owner' },
      conversationId: null,
      who: first_person,
      for_whom: null,
    });
    const cli_headers = {
      'tailscale-user-login': 'owner@example.test',
      'x-regular-staff-client': JSON.stringify({
        kind: 'cli',
        device_id: 'mac',
        version: 'development',
      }),
    };
    const cli = await app.inject({ url: '/api/identity-proof', headers: cli_headers });
    expect(cli.json()).toEqual({
      principal: unidentified,
      conversationId: null,
      who: not_known,
      for_whom: null,
    });
    const cli_write = await app.inject({
      method: 'PATCH',
      url: '/api/tickets/t',
      headers: cli_headers,
      payload: {},
    });
    expect(cli_write.json().error.code).toBe('agent_forbidden');
    const update = await app.inject({ url: '/api/updates/identity-proof', headers: owner_headers });
    expect(update.json()).toEqual({
      principal: { kind: 'owner', id: 'owner' },
      conversationId: null,
      who: first_person,
      for_whom: null,
    });
    // Without a sign-in, a command has the rights of the User, and the record must not say that the
    // User did it.
    config.trusted_ingress_provider = null;
    const author = async (kind?: string) => {
      const client = JSON.stringify({ kind, device_id: 'mac', version: 'development' });
      const headers = kind ? { 'x-regular-staff-client': client } : {};
      const answer = (await app.inject({ url: '/api/identity-proof', headers })).json();
      expect(answer).toMatchObject({ principal: { kind: 'owner', id: 'owner' } });
      return answer.who;
    };
    for (const kind of ['cli', 'machine', undefined]) expect(await author(kind)).toEqual(not_known);
    expect(await author('browser')).toEqual(first_person);
    config.trusted_ingress_provider = 'tailscale';
    const owner_malformed = await app.inject({
      ...malformed,
      headers: { ...malformed.headers, 'tailscale-user-login': 'owner@example.test' },
    });
    expect(owner_malformed.statusCode).toBe(422);
    expect(owner_malformed.json().detail[0].type).toBe('json_invalid');
    for (const url of ['/api/projects', '/api/review-skips'])
      expect(
        (
          await app.inject({
            method: 'POST',
            url,
            headers: workerHeaders,
            payload: {},
          })
        ).statusCode,
      ).toBe(400);
  } finally {
    await memory.close({ deadline: monotonic_seconds() + 10 });
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

// Distinct risk: the desktop app cannot write or stream, another origin gains CORS access, or
// the home answers to a name that is not its own. Or a refused request goes on: the server refuses
// inside a hook, and the next hook ran when a new hook held the answer for a moment.
// Existing cases send no Origin. Inject covers the real hook, including a hijacked stream.
test('the desktop app origin may write and stream; other origins stay refused', async () => {
  const app = Fastify();
  const config = loadConfig(undefined, {
    REGULAR_STAFF_DB_PATH: join(tmpdir(), 'panels-desktop-origin-unused.sqlite'),
    REGULAR_STAFF_TEST_MODE: '1',
  });
  installMiddleware(app, config);
  app.post('/api/write', async () => ({ ok: true }));
  app.get('/api/read', async () => ({ ok: true }));
  app.get('/api/stream', async (_request, reply) => {
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    reply.raw.end(': keep-alive\n\n');
  });
  const allowed = (response: { headers: Record<string, unknown> }) =>
    response.headers['access-control-allow-origin'];
  try {
    for (const [app_address, hosted] of APP_ORIGINS.flatMap(
      (address) =>
        [
          [address, false],
          [address, true],
        ] as const,
    )) {
      const app_origin = { origin: app_address };
      config.trusted_ingress_provider = hosted ? 'tailscale' : null;
      config.trusted_ingress_allowed_login = hosted ? 'owner@example.test' : null;
      config.trusted_ingress_canonical_origin = hosted ? 'https://panels.example' : null;
      const write = await app.inject({
        method: 'POST',
        url: '/api/write',
        headers: app_origin,
        payload: {},
      });
      expect(write.statusCode).toBe(200);
      expect(allowed(write)).toBe(app_address);
      const stream = await app.inject({ url: '/api/stream', headers: app_origin });
      expect(allowed(stream)).toBe(app_address);
      const preflight = await app.inject({
        method: 'OPTIONS',
        url: '/api/write',
        headers: {
          ...app_origin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'content-type,x-regular-staff-artifact-root',
        },
      });
      expect(preflight.statusCode).toBe(204);
      expect(preflight.headers).toMatchObject({
        'access-control-allow-origin': app_address,
        'access-control-allow-methods': 'POST',
        'access-control-allow-headers': 'content-type,x-regular-staff-artifact-root',
      });
      const foreign_preflight = await app.inject({
        method: 'OPTIONS',
        url: '/api/write',
        headers: { origin: 'https://other.example', 'access-control-request-method': 'POST' },
      });
      expect(foreign_preflight.statusCode).toBe(404);
      expect(allowed(foreign_preflight)).toBeUndefined();
      config.home_name = null;
      for (const [host, status] of [
        ['127.0.0.1:8767', 200],
        ['localhost:8767', 200],
        ['[::1]:8767', 200],
        ['192.168.1.20:8767', 200],
        ['PANELS.example.:8443', hosted ? 200 : 403],
        ['other.example', 403],
        ['localhost.other.example', 403],
      ] as const) {
        const read = await app.inject({ url: '/api/read', headers: { host } });
        expect(read.statusCode, `${host} hosted=${hosted}`).toBe(status);
      }
      const unnamed = await app.inject({ url: '/api/read', headers: { host: 'panels.example' } });
      if (!hosted)
        expect(unnamed.json().error.message).toContain('set home_name to panels.example');
      const nameless = await app.inject({ url: '/api/read', headers: { host: ':' } });
      expect(nameless.statusCode).toBe(403);
      expect(nameless.json().error.message).not.toContain('home_name');
      // A home without Tailscale answers to one more name when its owner sets it.
      config.home_name = hosted ? null : 'Panels.example';
      for (const [origin, status, site] of [
        ['https://other.example', 403],
        ['null', 403],
        ['https://panels.example', 200],
        ['https://panels.example', 200, 'same-origin'],
        ['https://panels.example', 403, 'cross-site'],
        [app_address, 200, 'cross-site'],
        ['http://panels.example', hosted ? 403 : 200],
        [undefined, 200],
        [undefined, 403, 'cross-site'],
        [undefined, 403, 'same-site'],
      ] as [string | undefined, number, string?][]) {
        const response = await app.inject({
          method: 'POST',
          url: '/api/write',
          headers: {
            host: 'panels.example',
            ...(origin ? { origin } : {}),
            ...(site ? { 'sec-fetch-site': site } : {}),
          },
          payload: {},
        });
        expect(response.statusCode, `${origin} ${site} hosted=${hosted}`).toBe(status);
        expect(allowed(response)).toBe(origin === app_address ? origin : undefined);
      }
    }
  } finally {
    await app.close();
  }

  // A refusal ends the request, however long a later hook holds its answer. Without that, the next
  // hooks run on a refused request and can change its status.
  const whole = Fastify();
  const lifetime = install_request_lifetime(whole);
  let location: ServerLocation = {
    state: 'active',
    server_id: 'server_here',
    server_url: 'https://panels.example',
    move_number: 1,
  };
  let went_on = 0;
  installCompatibility(whole);
  install_server_link(whole, () => location);
  installMiddleware(whole, { ...config, app_sha: 'a'.repeat(40), home_name: null });
  whole.addHook('onSend', async (_request, _reply, payload) => {
    await new Promise((resolve) => setImmediate(resolve));
    return payload;
  });
  whole.addHook('preParsing', async (_request, _reply, payload) => {
    went_on++;
    return payload;
  });
  for (const url of ['/api/write', '/api/executor/lease', '/api/managers/chief/conversation/send'])
    whole.post(url, async () => ({ ok: true }));
  const refused = async (status: number, url: string, headers: Record<string, string>) => {
    const reply = await whole.inject({ method: 'POST', url, headers, payload: {} });
    expect(reply.statusCode, `${url} ${JSON.stringify(headers)}`).toBe(status);
    expect(went_on, `${url} ${JSON.stringify(headers)}`).toBe(0);
  };
  try {
    await refused(403, '/api/write', { host: 'other.example' });
    await refused(400, '/api/write', { 'x-regular-staff-client': 'not json' });
    await refused(409, '/api/write', { 'x-regular-staff-app-sha': 'b'.repeat(40) });
    await refused(426, '/api/write', { 'x-regular-staff-ios-build': '3' });
    await refused(413, '/api/managers/chief/conversation/send', { 'content-length': '99999999' });
    await refused(404, '/api/unknown', {});
    await refused(409, '/api/executor/lease', {
      [SERVER_ID_HEADER]: 'another',
      [MOVE_NUMBER_HEADER]: '1',
    });
    location = { ...location, state: 'moved' };
    await refused(503, '/api/write', {});
    location = { ...location, state: 'active' };
    expect((await whole.inject({ method: 'POST', url: '/api/write', payload: {} })).json()).toEqual(
      { ok: true },
    );
    expect(went_on).toBe(1);
    went_on = 0;
    lifetime.seal();
    await refused(503, '/api/write', {});
  } finally {
    await whole.close();
  }
});
