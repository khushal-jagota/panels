/** One real home, a stand-in of each service, and scripted agents. All names and keys are invented. */
import { randomUUID } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { SqliteProcessConversationSystem } from '../../conversation/system.ts';
import {
  AgentMessageCompleted,
  BackendPermissionAsk,
  PermissionAskRaised,
} from '../../conversation/backends/contracts.ts';
import { PermissionAskOption } from '../../conversation/events.ts';
import { text_message_content } from '../../conversation/message_content.ts';
import { ConversationMessageFiles } from '../../conversation/record/message_files.ts';
import { create_backend_runtime } from '../../conversation/snapshot/composition.ts';
import { TicketModelSnapshots } from '../../conversation/snapshot/testing/ticket_models.ts';
import { ScriptedBackendRegistry } from '../../conversation/testing/scripted_registry.ts';
import { CHIEF, OWNER } from '../../core/contracts.ts';
import { startServer, type StartedServer } from '../../core/start.ts';
import { create_test_environment_runtime } from '../../environments/testing/composition.ts';
import { Signal } from '../../core/changes/index.ts';
import type { Memory } from '../../memory/memory.ts';
import { write_claims_card } from '../../review_skips/claims.ts';
import { launch_headers } from '../../testing/launch_identity.ts';
import { create, fixture, fixture_path, propose, read } from '../../tests/ticket_fixture.ts';
import {
  STAND_IN_TOKENS,
  start_slack_stand_in,
  type SlackStandIn,
} from '../slack/testing/slack_stand_in.ts';
import {
  STAND_IN_TOKEN,
  start_telegram_stand_in,
  type TelegramStandIn,
} from '../telegram/testing/telegram_stand_in.ts';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
vi.setConfig({ testTimeout: 40_000 });
const until = <Result>(check: () => Result) =>
  vi.waitFor(check, { timeout: 8000, interval: 20 }) as Promise<Awaited<Result>>;

async function home() {
  const slack = await start_slack_stand_in();
  const telegram = await start_telegram_stand_in();
  const database = fixture();
  const path = fixture_path(database);
  const root = dirname(path);
  database.write((tx) => {
    // The rows that the start of the application writes and the seed lacks.
    tx.run("INSERT INTO navigation_meta VALUES(1,'source',7,'cards-view',0)");
    tx.run("INSERT INTO conversation_runtime_epoch VALUES(1,'cards')");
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
    REGULAR_STAFF_APP_ROOT: resolve(import.meta.dirname, '../../..'),
  }))
    vi.stubEnv(key, value);
  const judged = vi.fn();
  const claims = [
    { id: 1, text: 'The office is in Oslo.' },
    { id: 2, text: 'The office is in Rome.' },
  ];
  const memory = {
    agents_changed: new Signal(),
    front: { claims: () => claims, judge: judged },
    start() {},
    close: async () => {},
    settled: async () => {},
  } as unknown as Memory;
  const registry = new ScriptedBackendRegistry();
  let core!: SqliteProcessConversationSystem;
  const start = () =>
    startServer({
      slack_address: slack.address,
      telegram_address: telegram.address,
      createMemory: () => memory,
      createEnvironments: create_test_environment_runtime,
      createBackendServices(context) {
        const runtime = create_backend_runtime({
          database: context.database,
          config: context.config,
          now: () => context.clock.now(),
        });
        runtime.backend_snapshots = new TicketModelSnapshots();
        return runtime;
      },
      createConversationCore({ record, publication, config, ...context }) {
        core = new SqliteProcessConversationSystem({
          store: record.store,
          write_admission: context.write_admission,
          backend_registry: registry.registry,
          execution_refusal: () => null,
          delivery_model_refusal: () => null,
          message_files: new ConversationMessageFiles(config.db_path),
          unix_time_now: () => context.clock.nowUnix(),
          require_runtime_ownership: context.require_runtime_ownership,
          require_signal_current: () => publication.current_read(),
          save_attempt: publication.save_attempt,
          publish_event: (event) => record.live_tail.publish_event(event),
          publish_frame: (id, frame) => record.live_tail.publish_frame(id, frame),
          publish_status_changed: (id) => record.live_tail.publish_status_changed(id),
          emit_change: () => context.changes.emit(),
        });
        return registry.attach_core(core);
      },
    });
  let server: StartedServer = await start();
  const stop = () => server.close({ deadline: performance.now() / 1000 + 5 });
  cleanups.push(
    () => slack.close(),
    () => telegram.close(),
    () => registry.close(),
    () => stop(),
  );
  const call = async (path: string, body: object, headers = {}) => {
    const response = await fetch(`${server.address}/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    const answer = (await response.json()) as any;
    if (!response.ok) throw new Error(`${path}: ${JSON.stringify(answer)}`);
    return answer;
  };
  const chief = () =>
    database.read(
      (sql) =>
        sql.get<{ conversation_id: string }>(
          "SELECT conversation_id FROM agents WHERE agent_key='manager_chief'",
        )!.conversation_id,
    );
  const world = {
    ...{ slack, telegram, database, judged, call, chief, registry },
    core: () => core,
    async restart(while_off = () => {}) {
      await stop();
      while_off();
      server = await start();
    },
    async connect_slack() {
      const { code } = await call('/boss-chat/slack', STAND_IN_TOKENS);
      await until(() => expect(slack.lines).toBeGreaterThan(0));
      slack.write(code);
      await until(() => expect(slack.posted()).toContain('Connected. Write to me here.'));
    },
    async connect_telegram() {
      const { open_telegram } = await call('/boss-chat/telegram', { token: STAND_IN_TOKEN });
      telegram.press_start(open_telegram);
      await until(() => expect(telegram.posted()).toContain('Connected. Write to me here.'));
    },
    /** The next cards go where the User wrote last. */
    async write_from(place: SlackStandIn | TelegramStandIn, text: string) {
      place.write(text);
      await until(async () => {
        const got = await registry.inspect(chief());
        expect(got.flatMap((child) => child.delivered_text).join('\n')).toContain(text);
      });
    },
    ask_permission: async (title: string, detail: string | null = null) => {
      const ask = new BackendPermissionAsk({
        ...{ ask_id: title, title, detail },
        options: [
          ['once', 'Allow', 'allow_once'],
          ['always', 'Always allow', 'allow_always'],
          ['no', 'Do not allow', 'reject_once'],
        ].map(
          ([option_id, label, option_kind]) =>
            new PermissionAskOption({ option_id, label, option_kind } as never),
        ),
      });
      await registry.child(chief()).emit(new PermissionAskRaised({ ask }));
    },
    as_the_boss: (path: string, body: object) =>
      call(path, body, launch_headers(database, chief())),
  };
  return world;
}
const slack_card = (slack: SlackStandIn, part: string) => until(() => slack.card(part));
const telegram_card = (telegram: TelegramStandIn, part: string) => until(() => telegram.card(part));
const PROPOSAL = `# The plan\n\n${'A long line of the plan. '.repeat(1200)}\n\nThe last words.`;

// Risk: an answer does not go through the door of the app, or a card keeps its buttons after it.
test('the User answers each kind of card from Slack', async () => {
  const h = await home();
  const { slack, database } = h;
  await h.connect_slack();
  await h.write_from(slack, 'Start the work');

  const detail = 'echo "[literal](/path)"\n'.repeat(1600) + 'rm -r old-folder';
  await h.ask_permission('Delete the old folder', detail);
  const permission = await slack_card(slack, 'rm -r old-folder');
  const posts = slack.posted().join('\n');
  expect(posts).toContain('Delete the old folder');
  expect(posts).not.toContain('Allow this?');
  expect(posts.match(/echo "\[literal\]\(\/path\)"/g)).toHaveLength(1600);
  expect(permission.text).toMatch(/^```\n[\s\S]*\n```$/);
  expect(slack.buttons(permission)).toEqual(['Allow', 'Always allow', 'Do not allow']);
  slack.press(permission, 'Always allow');
  await until(() => expect(permission.text).toContain('You answered: Always allow'));
  expect(slack.buttons(permission)).toEqual([]);

  await h.registry.child(h.chief()).request_questions();
  const questions = await slack_card(slack, 'Which surfaces should change?');
  slack.press(questions, 'Answer');
  await until(() => expect(slack.views).toHaveLength(1));
  const inputs = slack.views[0]!.blocks.map(({ block_id }) => block_id);
  expect(inputs).toContain('q0:chosen');
  slack.submit({ 'q0:chosen': ['Composer', 'Transcript'], 'q1:chosen': ['Browser test'] });
  await until(() => expect(questions.text).toContain('You answered: Composer, Transcript'));
  // The Boss only writes this answer and does not send it.
  const content = text_message_content('Both changed.');
  await h.registry.child(h.chief()).emit(new AgentMessageCompleted({ content }));
  await h.registry.child(h.chief()).finish();
  await until(() => expect(slack.posted()).toContain('Both changed.'));

  const ticket = propose(
    database,
    create(database, { title: 'Price page' }),
    PROPOSAL,
    Math.floor(Date.now() / 1000),
  );
  // This test wrote the proposal beside the home, so the home needs a change of its own to look.
  slack.write('Go on');
  const review = await slack_card(slack, 'The last words.');
  const whole = slack.posted().join('');
  expect(whole).toContain('Worker “Price page”');
  expect(whole.match(/A long line of the plan/g)).toHaveLength(1200);
  slack.press(review, 'Send back');
  await until(() => expect(slack.views).toHaveLength(2));
  slack.submit({ 'note:words': 'Shorter, please.' });
  await until(() => expect(review.text).toContain('Sent back: Shorter, please.'));
  expect(read(database, ticket.id).pending_proposal).toBeNull();

  await h.as_the_boss('/credentials/requests', {
    ...{ name: 'Heron key', provider: 'Heron', use: 'Reads the prices', auth_kind: 'bearer' },
    ...{ request_id: randomUUID(), header_name: null, help: null, help_url: null },
    replacement: null,
  });
  const key = await slack_card(slack, 'Heron key');
  expect(key.text).toContain('Add a key from Heron');
  expect(slack.buttons(key)).toContain('No');
  slack.press(key, 'Give the key');
  await until(() => expect(slack.views).toHaveLength(3));
  slack.submit({ 'key:words': 'invented-value' });
  await until(() => expect(key.text).toContain('Heron key: saved.'));
  expect(slack.posted().join('')).not.toContain('invented-value');

  await h.as_the_boss('/connections/sign-in-requests', { service: 'github', reason: 'To push' });
  const sign_in = await slack_card(slack, 'To push');
  expect(sign_in.text).toContain('Connect GitHub');
  expect(slack.buttons(sign_in)).toContain('No');
  slack.press(sign_in, 'No');
  await until(() => expect(slack.buttons(sign_in)).toEqual([]));

  database.write((tx) =>
    write_claims_card(tx, [
      { id: 1, found_at: Date.now() / 1000 },
      { id: 2, found_at: Date.now() / 1000 },
    ]),
  );
  slack.write('And the claims?');
  const claims = await slack_card(slack, 'The office is in Oslo.');
  slack.press(claims, 'Accept all');
  await until(() => expect(claims.text).toContain('Accepted.'));
  expect(h.judged.mock.calls).toEqual([[[1, 2], true]]);
});

// Risk: many old cards flood the chat, a restart loses or doubles a card, a card answered in the
// app keeps its buttons, or a second press answers again.
test('cards that already wait come on request, and each card ends one time', async () => {
  const h = await home();
  const { slack, telegram, database } = h;
  const tickets = ['Oak', 'Elm', 'Ash'].map((title) =>
    propose(database, create(database, { title }), `The plan of ${title}.`),
  );
  await h.connect_slack();
  await h.connect_telegram();
  await h.write_from(telegram, 'Good morning');
  const line = await telegram_card(telegram, '3 cards already wait.');
  expect(telegram.posted().join('')).not.toContain('The plan of');
  // A stop between the post and its row would give the line a second time, as each text in Telegram.
  await until(() =>
    expect(
      database.read((sql) => sql.get("SELECT 1 FROM boss_chat_cards WHERE state='posted'")),
    ).toBeTruthy(),
  );
  await h.restart();
  telegram.press(line, 'Show them');
  const [oak, elm, ash] = await Promise.all(
    ['Oak', 'Elm', 'Ash'].map((title) => telegram_card(telegram, `The plan of ${title}.`)),
  );
  await until(() => expect(telegram.buttons(line)).toEqual([]));

  telegram.press(oak!, 'Approve');
  telegram.press(oak!, 'Approve');
  await until(() => expect(oak!.text).toContain('Approved.'));
  await until(() => expect(telegram.notices.join()).toMatch(/settled already|not waiting|changed/));
  expect(telegram.buttons(oak!)).toEqual([]);

  // The User answers one in the app, while the home and the place are apart for a moment.
  const [, second] = tickets;
  const { proposal_id, pending_proposal } = read(database, second!.id);
  await h.call(`/tickets/${second!.id}/decision-operations/app-1`, {
    ...{ decision: 'send_back', message: 'From the app' },
    ...{ field: pending_proposal!.field, proposal_id },
  });
  await until(() => expect(elm!.text).toContain('Sent back: From the app'));
  expect(telegram.buttons(elm!)).toEqual([]);

  // The home stops before it knows that Telegram posted the question.
  telegram.fail_next('sendMessage', 'no_answer');
  telegram.press(ash!, 'Send back');
  const question = await telegram_card(telegram, 'Your words');
  await h.restart();
  telegram.write('Add the costs.', { reply_to_message: { message_id: question.message_id } });
  await until(() => expect(ash!.text).toContain('Sent back: Add the costs.'));
  expect(telegram.posts.filter(({ text }) => text.includes('The plan of'))).toHaveLength(3);
  expect(slack.posted()).toEqual(['Connected. Write to me here.']);
});

// Risk: The Boss cannot be stopped, or a message that waits is lost or cannot be changed.
test('the User runs The Boss from Telegram with commands and buttons', async () => {
  const h = await home();
  const { telegram, database } = h;
  await h.connect_telegram();
  await h.write_from(telegram, 'Start the work');
  await h.ask_permission(
    'Run a command',
    'echo "still here"\n'.repeat(2000) + 'echo "end of command"',
  );
  const command = await telegram_card(telegram, 'end of command');
  expect(
    telegram
      .posted()
      .join('\n')
      .match(/still here/g),
  ).toHaveLength(2000);
  expect(telegram.buttons(command)).toEqual(['Allow', 'Always allow', 'Do not allow']);
  telegram.press(command, 'Do not allow');
  await until(() => expect(telegram.buttons(command)).toEqual([]));
  telegram.write('/queue Then the second part');
  telegram.write('/menu');
  const menu = await telegram_card(telegram, 'Messages that wait: 1');
  expect(menu.text).toContain('- Works now');
  telegram.press(menu, 'Waiting messages');
  const held = await telegram_card(telegram, 'Then the second part');
  telegram.press(held, 'Edit');
  const change = await telegram_card(telegram, 'Your message');
  telegram.press(change, 'Change');
  const words = await until(() => {
    const post = telegram.posts.at(-1)!;
    expect(post.reply_markup).toEqual({ force_reply: true });
    return post;
  });
  telegram.write('Then the third part', { reply_to_message: { message_id: words.message_id } });
  await until(() => expect(held.text).toContain('Changed to:'));
  telegram.write('/stop');
  await until(() => expect(telegram.posted()).toContain('Stopped.'));
  await until(async () => {
    const got = (await h.registry.inspect(h.chief())).flatMap((child) => child.delivered_text);
    expect(got.join('\n')).toContain('Then the third part');
    expect(got.join('\n')).not.toContain('Then the second part');
  });

  await h.core().record_message_to_owner(h.chief(), text_message_content('Is this right?'), {
    ...{ sender_label: 'The Boss', sender: CHIEF, recipient: OWNER },
  });
  await until(() => expect(telegram.posted()).toContain('Is this right?'));

  telegram.write('/dangerous');
  telegram.press(await telegram_card(telegram, 'It is off.'), 'Turn on');
  await until(() => expect(telegram.posted().join()).toContain('Dangerous mode is on.'));
  const before = h.chief();
  telegram.write('/new');
  telegram.press(await telegram_card(telegram, 'New conversation'), 'Start a new conversation');
  await until(() => expect(telegram.card('New conversation').text).toContain('The next message'));
  await h.write_from(telegram, 'A fresh start');
  expect(h.chief()).not.toBe(before);
  telegram.write('/history');
  const history = await telegram_card(telegram, 'Earlier conversations');
  telegram.press(history, telegram.buttons(history)[0]!);
  const file = await until(() => telegram.posts.findLast((post) => post.file)!.file!);
  expect(file.bytes).toContain('**You**\n\nStart the work');
  expect(file.bytes).toContain('**The Boss**\n\nIs this right?');
  expect(database.read((sql) => sql.get('SELECT enabled FROM dangerous_mode'))).toEqual({
    enabled: 1,
  });
});
