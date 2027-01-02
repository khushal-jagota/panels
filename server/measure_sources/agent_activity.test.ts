import { dirname } from 'node:path';
import Fastify from 'fastify';
import { registerArea } from '../core/authority/register.ts';
import type { DatabaseReaders } from '../database_readers/index.ts';
import { answer, type ReadName } from '../database_readers/reads.ts';
import { routes as schedule_routes } from '../schedules/routes.ts';
import { installCompatibility } from '../core/http/compatibility.ts';
import { saved_keys_at } from '../testing/saved_keys.ts';
import type { WorkActivityDay } from './contracts.ts';
import { work_activity_routes } from './work_activity_routes.ts';
import { expect, test, vi } from 'vitest';
import { ChangeSignal } from '../core/changes/index.ts';
import { TestClock } from '../core/clock.ts';
import { loadConfig } from '../core/config.ts';
import { OWNER } from '../core/contracts.ts';
import { ConversationStore } from '../conversation/record/data/store.ts';
import {
  AgentMessageEventPayload,
  AgentTurnStartedEventPayload,
  BackgroundTaskStartedEventPayload,
  MessageToOwnerEventPayload,
  PermissionAnsweredEventPayload,
  PermissionAskedEventPayload,
  PromptEventPayload,
  ToolCallFinishedEventPayload,
  ToolCallStartedEventPayload,
  TurnEndedEventPayload,
} from '../conversation/events.ts';
import type { ConversationEventPayload } from '../conversation/events.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { create_dataset } from '../datasets/data/index.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { page_readings_snapshot, write_page } from '../managers/pages.ts';
import { configure_page_documents } from '../pages/manager_documents.ts';
import { create, edit, fixture, fixture_path, manager } from '../tests/ticket_fixture.ts';
import { create_source, submit_script } from './actions.ts';
import { read_run_detail, read_source } from './data.ts';
import { SourceDispatcher } from './dispatcher.ts';
import { request_run } from './run_actions.ts';
import { Runtime } from './runtime/supervisor.ts';
import { AgentAnswerRefused } from '../drivers/core/question.ts';
import { launch_headers } from '../testing/launch_identity.ts';
import type { Fact, MonthFacts, WrappedPage, WrappedView } from '../wrapped/contracts.ts';
import { says_you_are_right, telling_words } from '../wrapped/logic/wording.ts';
import { save_start } from '../wrapped/pages.ts';
import { create_wrapped_routes } from '../wrapped/routes.ts';
import { WrappedMonths } from '../wrapped/service.ts';
import { find_writer_with } from '../wrapped/writer.ts';
import { write_page as write_wrapped_page } from '../wrapped/writing.ts';

const unix = (iso: string) => Date.parse(iso) / 1000;

/** Risk: a name that only the finished page can show reaches an agent that writes, corrects or repairs. */
async function expect_no_private_name_in_a_writing_step() {
  const fact = (id: string, more: Partial<Fact> = {}): Fact => ({
    ...{ id, says: `${id} is true.`, values: { days: '5 days' }, tile: ['5', id] },
    ...{ scenes: ['stamp'], draws: {} },
    ...more,
  });
  const title = 'Fix the Quillmoor menu';
  const facts: MonthFacts = {
    ...{ month: '2026-09', name: 'September', staff: [], to_judge: [] },
    said: ['where is {quillmoor.menu}'],
    ...{ answers_to_no: [], seed: 1, character: null, titles: [title, 'Bigger goat'] },
    numbers: [{ label: 'jobs finished', value: '9' }],
    private_names: [
      { text: 'Quillmoor', shared: 'one project', in_any_case: true },
      { text: 'Bramblewick', shared: 'one Manager', in_any_case: true },
    ],
    facts: [
      fact('came_back', {
        ...{ values: { project: 'Quillmoor' }, hidden: { project: 'one project' } },
      }),
      fact('busiest_manager', {
        ...{ values: { manager: 'Bramblewick' }, hidden: { manager: 'one Manager' } },
      }),
      // The judge approved this title.
      fact('fastest', { says: `The fastest job: “${title}”.`, values: { job: `“${title}”` } }),
      ...[fact('at_once'), fact('best_day')],
    ],
  };
  const story = (more: string) => ({
    ...{ opening: '', ending: 'That was it.' },
    screens: Object.entries({
      came_back: `{came_back.project} waited${more}`,
      busiest_manager: '{busiest_manager.manager} did it',
      fastest: `{fastest.job} was fast${more && ', wrote “quillmoor”!'}`,
      ...{ at_once: 'You did it', best_day: 'You rested' },
    }).map(([id, text]) => ({ fact: id, scene: 'stamp', lines: [{ size: 'title', text }] })),
    type: {
      ...{ name: more ? 'The Bramblewick Fan' : 'The Goat Keeper' },
      ...{ because: ['a', 'b', 'c'], turn: 'You keep it.' },
    },
  });
  const long = story(' and waited'.repeat(9));
  const answers = [long, long, story('')];
  const asked: string[] = [];
  const written = await write_wrapped_page(facts, async (text) => {
    asked.push(text);
    return { text: JSON.stringify(answers.shift()), input_tokens: 1, output_tokens: 1 };
  });
  expect(asked).toHaveLength(3);
  for (const question of asked) {
    expect(question).not.toMatch(/quillmoor|bramblewick/i);
    expect(question).toContain('{came_back.project} = one project');
    expect(question).toContain('“Bigger goat”');
  }
  expect(asked[1]).toContain('[came_back, stamp] one project waited and waited');
  expect(asked[2]).toMatch(/has \d+ characters\. The most is 80: one project waited/);
  // The page of the person still has the names, each beside the words of a shared copy.
  expect(written?.page.screens.slice(0, 3).map(({ lines }) => lines[0]!.text)).toEqual([
    ...['[[0]] waited', '[[1]] did it', '[[2]] was fast'],
  ]);
  expect(written?.page.names).toEqual([
    ...[
      ['Quillmoor', 'one project'],
      ['Bramblewick', 'one Manager'],
      [`“${title}”`, 'one job'],
    ],
  ]);
}

test('a source reads daily work starts, a page sees corrected Wednesday activity, and a wrapped month says only what the record holds', async () => {
  const database = fixture();
  const ticket = create(database, { project_id: 'project_vylo' });
  const supervisor = manager(database, 'Fixture Manager');
  const clock = new TestClock('2026-10-14T12:00:00Z');
  const now = clock.nowUnix();
  let stamp = unix('2026-10-05T00:00:00Z');
  const store = new ConversationStore(database, { integer_now: () => stamp });

  const conversation = (
    id: string,
    backend: string,
    identity: string[][],
    machine = HOME_MACHINE_ID,
  ) => {
    database.write((tx) =>
      tx.run(
        `INSERT INTO conversations(conversation_id,backend_key,identity_environment_variables,
           workspace_folder,access,created_at,machine_id) VALUES(?,?,?,'','workspace',?,?)`,
        [id, backend, JSON.stringify(identity), stamp, machine],
      ),
    );
  };
  conversation('older-worker', 'claude', [
    ['PLAN_ACTOR', 'worker'],
    ['PLAN_TICKET_ID', ticket.id],
  ]);
  conversation(
    'newer-worker',
    'codex',
    [
      ['PLAN_ACTOR', 'worker'],
      ['PLAN_TICKET_ID', ticket.id],
    ],
    ORIGINAL_MAC_MACHINE_ID,
  );
  conversation('manager', 'antigravity', [
    ['PLAN_ACTOR', 'manager'],
    ['PLAN_MANAGER_ID', supervisor],
  ]);
  conversation('chief', 'codex', [['PLAN_ACTOR', 'chief']]);
  const event = (id: string, at: string, payload: ConversationEventPayload) => {
    stamp = unix(at);
    store.append_event(id, payload);
  };
  const start = () => new AgentTurnStartedEventPayload({ turn_number: 1, reason: 'Fixture' });
  const finish = () => new TurnEndedEventPayload({ ending: 'completed' });
  const call = (title: string, id: string) =>
    new ToolCallStartedEventPayload({
      title,
      tool_call_id: id,
      tool_kind: 'other',
      detail: null,
    });
  const completed = (id: string) =>
    new ToolCallFinishedEventPayload({
      tool_call_id: id,
      tool_call_status: 'completed',
      detail: null,
    });
  const background = (id: string) =>
    new BackgroundTaskStartedEventPayload({
      task_id: id,
      task_description: 'Fixture task',
    });
  event('older-worker', '2026-10-06T23:00:00Z', start());
  event('older-worker', '2026-10-07T01:00:00Z', call('Agent', 'child-one'));
  event('older-worker', '2026-10-07T01:05:00Z', completed('child-one'));
  event('older-worker', '2026-10-07T02:00:00Z', finish());
  event('newer-worker', '2026-10-07T01:00:00Z', start());
  event('newer-worker', '2026-10-07T01:10:00Z', background('agent:direct'));
  event('newer-worker', '2026-10-07T01:20:00Z', background('command:shell'));
  event('newer-worker', '2026-10-07T03:00:00Z', finish());
  event('newer-worker', '2026-10-08T01:00:00Z', start());
  event('newer-worker', '2026-10-08T01:10:00Z', background('agent:direct'));
  event('newer-worker', '2026-10-08T02:00:00Z', finish());
  stamp = unix('2026-10-08T04:00:00Z');
  const prompt = (message: string) =>
    new PromptEventPayload({
      sender_label: 'Owner',
      mode: 'queue',
      content: text_message_content(message),
    });
  store.append_delivered_prompt('manager', {
    prompt: prompt('Do work'),
    extra_prompts: [prompt('Also review')],
    model_change: null,
    owner_read_through_sequence: null,
  });
  event('manager', '2026-10-08T04:15:00Z', call('Run invoke_subagent', 'agy-child'));
  event('manager', '2026-10-08T04:20:00Z', completed('agy-child'));
  event('manager', '2026-10-08T05:00:00Z', finish());
  event('chief', '2026-10-09T01:00:00Z', start());

  const authority = { principal: OWNER, now };
  const source = database.write((tx) =>
    create_source(
      tx,
      {
        name: 'Activity',
        scope: { project_id: 'project_vylo', account: 'panels' },
        responsible: { kind: 'chief', id: 'chief' },
      },
      authority,
    ),
  );
  const dataset = database.write((tx) =>
    create_dataset(
      tx,
      {
        name: 'Agent activity by week',
        project_id: 'project_vylo',
        source_id: source.id,
        timezone: 'UTC',
        reports_every: 'week',
        dimensions: [{ name: 'project', label: 'Project' }],
        fields: ['agent_hours', 'agents', 'agents_including_observed_subagents'].map((name) => ({
          name,
          label: name,
          unit: 'agents',
          kind: 'amount',
        })),
      },
      now,
    ),
  );
  const script = database.write((tx) =>
    submit_script(
      tx,
      source.id,
      {
        expected_revision: read_source(tx, source.id).source_revision,
        text: `export default async ({agent_activity, context, record_dataset}) => {
      const query = {first_date: '2026-10-07', last_date: '2026-10-13', timezone: 'UTC'};
      const [week, extra] = await agent_activity({...query, period: 'week', week_start: 'wednesday'});
      const days = await agent_activity({...query, period: 'day'});
      if (extra || week.date !== query.first_date || week.query_end_at !== Date.parse('2026-10-14T00:00:00Z') / 1000 ||
          days.reduce((sum, day) => sum + day.total.agents, 0) <= week.total.agents)
        throw new Error('Bad period calculation');
      const {date, projects, total, subagent_limitation, ...coverage} = week;
      const rows = projects.map(({project, project_id, ...values}) => ({
        dimensions: {project: project_id ?? 'unassigned'}, values,
      }));
      rows.push({dimensions: {project: 'home'}, values: total});
      await record_dataset(context.dataset_outputs[0].dataset_id, date, rows, {
        ...coverage, labels: {project: {home: 'All projects', project_vylo: 'Vylo', unassigned: 'No project'}},
      });
    };`,
      },
      authority,
    ),
  );

  configure_page_documents();
  const binding = {
    kind: 'dataset',
    dataset_id: dataset.id,
    periods: 2,
    columns: [
      { kind: 'date' },
      { kind: 'dimension', name: 'project' },
      { kind: 'field', name: 'agent_hours' },
      { kind: 'field', name: 'agents' },
      { kind: 'field', name: 'agents_including_observed_subagents' },
    ],
  };
  const page = {
    kind: 'headroom.page',
    version: 1,
    title: 'Activity',
    summary: '',
    blocks: [
      {
        type: 'table',
        id: 'activity',
        columns: ['Week', 'Project', 'Hours', 'Agents', 'With children'],
        binding,
      },
    ],
  };
  database.write((tx) => write_page(tx, supervisor, { page }, (same) => same));
  const owner = {};
  const view = () =>
    database.read((sql) => {
      const snapshot = page_readings_snapshot(sql, supervisor, clock.now(), undefined, owner, {
        part: '0',
        chart_ranges: '{}',
      });
      return { revision: snapshot.revision, page: snapshot.read() };
    });
  const before = view();
  expect(before.page.tables).toMatchObject({ activity: { rows: [] } });
  const config = loadConfig('/missing-activity-test-config', {
    REGULAR_STAFF_DB_PATH: fixture_path(database),
    REGULAR_STAFF_TEST_MODE: '1',
  });
  const saved_keys = saved_keys_at(database, config.db_path, now);
  const dispatcher = new SourceDispatcher({
    context: {
      database,
      changes: new ChangeSignal(),
      clock,
      config,
      saved_keys,
      assert_database_owned() {},
    },
    runtime: new Runtime(),
  });
  const run = async (mode: 'test' | 'collection') => {
    const queued = database.write((tx) =>
      request_run(tx, source.id, {
        mode,
        history: null,
        expected_script_revision: script.active_script!.revision,
        ...authority,
      }),
    );
    expect(dispatcher.poll_once()).toEqual([queued.id]);
    await dispatcher.settled();
    const detail = database.read((sql) => read_run_detail(sql, queued.id));
    expect(detail.run.status, JSON.stringify(detail.run.failure)).toBe('succeeded');
  };
  try {
    await run('test');
    const tested = view();
    expect(tested.page).toEqual(before.page);
    await run('collection');
    const collected = view();
    expect(collected.revision).not.toBe(tested.revision);
    expect(collected.page.tables).toMatchObject({
      activity: {
        rows: expect.arrayContaining([
          ['2026-10-07', 'All projects', '5', '3', '6'],
          ['2026-10-07', 'Vylo', '5', '2', '5'],
          ['2026-10-07', 'No project', '0', '1', '1'],
        ]),
        notice: expect.stringContaining('Some work turns have no recorded duration.'),
      },
    });
    edit(database, ticket, { manager_id: supervisor });
    event('chief', '2026-10-09T03:00:00Z', finish());
    await run('collection');
    const corrected = view();
    expect(corrected.page.tables).toMatchObject({
      activity: {
        rows: expect.arrayContaining([
          ['2026-10-07', 'All projects', '7', '3', '6'],
          ['2026-10-07', 'Vylo', '5', '2', '5'],
        ]),
      },
    });
    expect(corrected.page.tables).not.toMatchObject({
      activity: { notice: expect.stringContaining('Some work turns have no recorded duration.') },
    });
  } finally {
    await dispatcher.stop({ deadline: performance.now() / 1000 + 5 });
  }

  event('older-worker', '2026-10-08T03:00:00Z', start());
  event(
    'older-worker',
    '2026-10-08T03:00:30Z',
    new PromptEventPayload({
      sender_label: 'Owner',
      mode: 'steer',
      content: text_message_content('Extra input'),
    }),
  );
  event('older-worker', '2026-10-08T03:01:00Z', finish());
  event(
    'older-worker',
    '2026-10-08T04:30:00Z',
    new PromptEventPayload({
      sender_label: 'Panels',
      mode: 'queue',
      system_generated: true,
      content: text_message_content('/compact'),
    }),
  );
  saved_keys.save({
    reference: { scheme: 'local', name: 'Panels_work_activity_read' },
    auth_kind: 'bearer',
    secret: { kind: 'bearer', token: 'fixture-only' },
  });
  // The Ticket's own Project wins over the Manager's, and each date counts on its own UTC day.
  const dates = (id: string, created: string, done: string | null) =>
    database.write((tx) =>
      tx.run('UPDATE tickets SET created_at=?,done_at=? WHERE id=?', [
        unix(created),
        done && unix(done),
        id,
      ]),
    );
  const managed = create(database, { project_id: 'project_other' });
  edit(database, managed, { manager_id: supervisor });
  dates(ticket.id, '2026-10-07T23:59:59Z', null);
  dates(managed.id, '2026-10-08T00:00:00Z', '2026-10-10T23:59:59Z');
  dates(create(database).id, '2026-10-05T12:00:00Z', '2026-10-08T12:00:00Z');
  const app = Fastify();
  installCompatibility(app);
  registerArea(app, { prefix: '/api', routes: work_activity_routes }, { database, clock, config });
  try {
    const url = '/api/work-activity?first_date=2026-10-05&last_date=2026-10-10';
    // No trusted ingress: the usual anonymous local owner default must not grant access.
    expect((await app.inject({ url })).statusCode).toBe(403);
    expect((await app.inject({ url, headers: { authorization: 'Bearer wrong' } })).statusCode).toBe(
      403,
    );
    const response = await app.inject({ url, headers: { authorization: 'Bearer fixture-only' } });
    expect(response.statusCode, response.body).toBe(200);
    const { days } = response.json<{ days: WorkActivityDay[] }>();
    expect(days[0]).toMatchObject({ unavailable_reason: expect.any(String), projects: [] });
    const project = (index: number, id: string | null) =>
      days[index].projects.find((row) => row.project_id === id);
    const counts = (index: number, id: string | null) => {
      const row = project(index, id)!;
      return [row.tickets_worked_on, row.agent_runs, row.tickets_created, row.tickets_finished];
    };
    expect(counts(2, 'project_vylo')).toEqual([1, 1, 1, 0]);
    expect(counts(3, 'project_vylo')).toEqual([1, 3, 0, 0]);
    // This Ticket kept its own project when it moved to a Manager with another one.
    expect(counts(3, 'project_other')).toEqual([0, 0, 1, 0]);
    expect(counts(3, null)).toEqual([0, 0, 0, 1]);
    expect(counts(4, null)).toEqual([0, 1, 0, 0]);
    expect(counts(5, 'project_other')).toEqual([0, 0, 0, 1]);
  } finally {
    await app.close();
  }

  // September, wrapped. Risk: a page shows an invented number or a private word, counts a message
  // twice or in the wrong month, or an agent opens it.
  const said = (at: string, text: string, sender_message_id: string, chat = 'manager') =>
    event(
      chat,
      at,
      new PromptEventPayload({
        ...{ sender_label: 'Owner', sender: OWNER, mode: 'queue', sender_message_id },
        content: text_message_content(text),
      }),
    );
  const often = {
    ...{ ok: 6, yes: 5, shorter: 4, 'go on': 3, 'the goat again': 3 },
    // The word list stops the first one, and the agent must stop the second one.
    ...{ 'call my doctor': 9, 'krebs macht müde': 8 },
  };
  for (const [text, times] of Object.entries(often))
    for (let i = 0; i < times; i++) said(`2026-09-0${i + 1}T10:00:00Z`, text, `${text} ${i}`);
  said('2026-09-20T10:00:00Z', 'ok', 'ok 0');
  // In London this is 1 October.
  said('2026-09-30T23:30:00Z', 'ok', 'after midnight');
  for (const title of ['Draw a goat', 'Bigger goat', 'Goat with a hat', 'No goat'])
    dates(create(database, { title }).id, '2026-09-08T10:00:00Z', null);
  dates(create(database, { title: 'Wait for spring' }).id, '2026-08-01T00:00:00Z', null);
  edit(database, ticket, { title: 'Paint the door' });
  database.write((tx) =>
    tx.run("UPDATE tickets SET conversation_id='older-worker' WHERE id=?", [ticket.id]),
  );
  event('older-worker', '2026-09-10T10:00:00Z', start());
  // Twelve times “no” in three chats. The answers to ten of them can go to the agent that reads them.
  const nos = [
    ...Array.from({ length: 6 }, () => ['no, smaller', 'You are right.'] as const),
    ...[0, 1].map(() => ['no, it is too big', 'It is small enough.'] as const),
    ...[0, 1].map(() => ['no, a hat', 'Done.'] as const),
    ['no, my doctor hates it', 'It stays.'] as const,
    ['no, green', 'It is green, as 4711 says.'] as const,
  ];
  for (const chat of ['talk-0', 'talk-1', 'talk-2']) conversation(chat, 'claude', []);
  let minutes = 0;
  /** An agent speaks with a message, or its last words are the answer. The other words are no answer. */
  const turn = (chat: number, text: string, answer: string, with_message: boolean) => {
    const id = `talk-${chat}`;
    const at = () => new Date(Date.UTC(2026, 8, 14, 9, minutes++)).toISOString();
    const words = (line: string) =>
      event(id, at(), new AgentMessageEventPayload({ content: text_message_content(line) }));
    said(at(), text, `turn ${minutes}`, id);
    words('You are right, I look at it.');
    if (with_message)
      event(
        id,
        at(),
        new MessageToOwnerEventPayload({
          ...{ sender_label: 'Fixture', sender: { kind: 'manager', id: supervisor } },
          ...{ recipient: OWNER, content: text_message_content(answer) },
        }),
      );
    words(with_message ? 'I wrote that you are right.' : answer);
    event(id, at(), finish());
  };
  nos.forEach(([no, answer], i) => {
    turn(i % 3, 'draw the goat', 'Here it is.', i % 2 === 0);
    turn(i % 3, no, answer, i % 2 === 0);
  });
  for (const chat of [0, 1, 2]) turn(chat, 'why is it taking so long', 'The goat.', true);
  turn(0, 'you are right about the goat', 'Good.', true);
  for (const chat of [0, 1, 2, 2]) turn(chat, "I don't care", 'Fine.', false);
  event('older-worker', '2026-09-10T11:00:00Z', finish());
  database.write((tx) =>
    tx.run("UPDATE managers SET avatar_default_character='sage',avatar_default_eyes='round'"),
  );
  const agreed = [
    'You are exactly right on both.',
    'no, you’re right',
    'I am sorry, and you are also right.',
  ];
  const other = [
    "I don't think you're right",
    'never say that you’re right',
    'Say if you are right.',
  ];
  expect([...agreed, ...other].filter(says_you_are_right)).toEqual(agreed);
  expect(telling_words('What the Tickets need to work on the iPhone')).toEqual(['iphone']);
  const screen = (fact: string, scene: string, text: string) => ({
    ...{ fact, scene, lines: [{ size: 'title', text }] },
    ...(scene === 'hits' && { remarks: ['Fine.', 'Yes.', 'We cut.', 'We went.', 'Again.'] }),
  });
  const story = (sign: string, day: string, type = 'The Goat Keeper') => ({
    opening: 'You like a goat.',
    screens: [
      screen(
        'you_are_right',
        'towers',
        'We said it in {you_are_right.staff}, you in {you_are_right.user}.',
      ),
      screen('character', 'spotlight', 'You are the {character.character}.'),
      screen('same_thing', 'sign', sign),
      screen('said_no', 'grid', 'You said no {said_no.no}. We held on {said_no.held}.'),
      screen(
        'taking_so_long',
        'sign',
        'You asked {taking_so_long.question} in {taking_so_long.chats}.',
      ),
      screen('i_dont_care', 'shrug', 'You did not care in {i_dont_care.messages}.'),
      screen('still_open', 'calendar', day),
    ],
    type: { name: type, because: ['a', 'b', 'c'], turn: 'You keep it.' },
    ending: 'A goat for the fixture-manager.',
  });
  const good = '“{still_open.job}” waits for {still_open.days}.';
  const invented = 'You asked “are we there”.';
  const answers = [
    story('You wanted 9 goats.', good, 'The fixture manager Fan'),
    story(invented, 'It waits for ten weeks.'),
    story(invented, good),
  ];
  const questions: string[] = [];
  let judged = '';
  let read = '';
  let refuses = true;
  let approves_all = true;
  let is_ready = false;
  const wrapped = new WrappedMonths({
    database,
    now: () => clock.nowUnix(),
    find_writer: async () => ({
      able: [{ key: 'sample', label: 'Sample' }],
      silent: [],
      looking: !is_ready,
      writer: !is_ready
        ? null
        : {
            choice: { backend_key: 'sample', account_id: 'second', model_id: 'sample' },
            ...{ key: 'sample', agent_label: 'Sample', model: 'sample', tokens_for: () => 25_000 },
            async ask(text) {
              if (refuses) throw new AgentAnswerRefused('usage_limit', 'Later');
              let answer: unknown;
              if (text.includes('"harmless"')) {
                judged = text;
                const lines = [...text.matchAll(/^(\d+)\. (.*)$/gm)];
                const harmless = lines.filter(
                  ([, , line]) => approves_all || !/krebs|tumour|PIN|Keller/.test(line!),
                );
                answer = { harmless: harmless.map(([, number]) => Number(number)) };
              } else if (text.includes('"held"')) {
                read = text;
                const held = [...text.matchAll(/^(\d+)\. .*\n   Agent: It is small enough/gm)];
                answer = { held: held.map(([, number]) => Number(number)) };
              } else {
                questions.push(text);
                answer = approves_all ? {} : answers.shift();
              }
              return { text: JSON.stringify(answer), input_tokens: 10, output_tokens: 1 };
            },
          },
    }),
  });
  const pages = Fastify();
  installCompatibility(pages);
  registerArea(
    pages,
    { prefix: '/api', routes: create_wrapped_routes(wrapped) },
    { database, clock, config },
  );
  const zone = 'Europe/London';
  const months = async (): Promise<WrappedView> => {
    const view = (await pages.inject(`/api/wrapped?zone=${zone}`)).json<WrappedView>();
    return view.months?.some(({ counting }) => counting) ? months() : view;
  };
  const wrap = async (month: string, agent = 'sample') => {
    const url = `/api/wrapped/${month}`;
    const { statusCode } = await pages.inject({ url, method: 'POST', payload: { zone, agent } });
    while ((await months()).running) await new Promise((done) => setTimeout(done, 5));
    return statusCode;
  };
  try {
    const headers = launch_headers(database, 'older-worker');
    const refused = await pages.inject({ url: `/api/wrapped?zone=${zone}`, headers });
    expect(refused.json()).toMatchObject({ error: { code: 'agent_forbidden' } });
    expect(await months()).toMatchObject({
      ...{ offer: { month: '2026-09', tokens: null }, agent: null },
      missing: { looking: true, agents: ['Sample'] },
    });
    is_ready = true;
    expect(await months()).toMatchObject({
      ...{ offer: { month: '2026-09', tokens: 25_000 }, missing: null },
      agent: { key: 'sample', label: 'Sample' },
    });
    await expect_no_wait_for_a_count({ database, clock, config }, zone);
    // The words go to no other agent than the one that the card named.
    await wrap('2026-09', 'other');
    expect((await months()).failed).toMatchObject({ problem: 'no_agent' });
    // A home that stopped during the work says so.
    database.write((tx) => save_start(tx, '2026-09', 1));
    const after_restart = new WrappedMonths({
      ...{ database, now: () => clock.nowUnix() },
      find_writer: async () => ({ writer: null, looking: false, silent: [], able: [] }),
    });
    expect((await after_restart.view(zone, false)).failed).toMatchObject({ problem: 'stopped' });
    // A home that cannot write the start does not count for ever.
    const full_disk = new WrappedMonths({
      now: () => clock.nowUnix(),
      find_writer: async () => ({ writer: null, looking: false, silent: [], able: [] }),
      database: {
        read: (read: never) => database.read(read),
        write: () => {
          throw new Error('Full');
        },
      } as never,
    });
    expect(() => full_disk.start('2026-09', zone, 'sample')).toThrow('Full');
    expect((await full_disk.view(zone, false)).running).toBeNull();
    // An agent that never answers is named after a minute.
    const driver = {
      manifest: { memory: { works_without_other_tools: true } },
      client: { label: 'Sample' },
    };
    const backends = { backend_ids: ['sample'], driver_of: () => driver };
    const find = find_writer_with(
      {
        accounts: (key: string) => [{ account_id: key, name: 'One' }],
        snapshot: async () => null,
      } as never,
      { backends, database } as never,
      '',
    );
    const clock_of_home = vi.spyOn(Date, 'now').mockReturnValue(0);
    expect(await find()).toMatchObject({ looking: true, silent: [] });
    clock_of_home.mockReturnValue(61_000);
    expect(await find()).toMatchObject({ looking: false, silent: ['Sample'] });
    clock_of_home.mockRestore();
    let listed = true;
    const opened: string[] = [];
    const on_account = find_writer_with(
      {
        accounts: () => [
          { account_id: 'sample', name: 'Home' },
          ...(listed ? [{ account_id: 'second', name: 'Studio' }] : []),
        ],
        snapshot: async () => ({ installed: true, available_models: [{ model_id: 'sample' }] }),
        machine: async () => ({
          drivers: [{ instance_id: 'sample' }],
          account: (_: string, id: string) => {
            opened.push(id);
            return {
              host: { environment: {} },
              executor: { answer_question: async () => ({ text: 'Answer' }) },
            };
          },
        }),
      } as never,
      { backends, database } as never,
      dirname(fixture_path(database)),
    );
    const offered = await on_account({
      backend_key: 'sample',
      account_id: 'second',
      model_id: 'sample',
    });
    expect(offered.writer?.agent_label).toEqual('Sample Studio');
    const signal = new AbortController().signal;
    await offered.writer!.ask('A fact', signal);
    listed = false;
    await expect(offered.writer!.ask('Another fact', signal)).rejects.toThrow('missing');
    expect(opened).toEqual(['second']);
    expect(await wrap('2026-10')).toBe(400);
    await wrap('2026-09');
    expect(await months()).toMatchObject({
      offer: { month: '2026-09' },
      failed: { problem: 'usage_limit', agent: 'Sample' },
    });
    expect(await on_account()).toMatchObject({
      writer: null,
      problem: expect.stringContaining('missing'),
    });
    refuses = false;
    // A judge that also approves the invented private lines gets no trust, so no line is left.
    await wrap('2026-09');
    expect((await months()).failed).toMatchObject({ problem: 'failed' });
    expect(questions.splice(0).join()).not.toMatch(/“[^”]*goat/i);
    approves_all = false;
    await wrap('2026-09');
    expect(await months()).toMatchObject({
      ...{ offer: null, failed: null },
      months: [{ month: '2026-09', type: 'The Goat Keeper' }],
    });
    // The draft, the editor and one repair. A second press asks for nothing.
    await wrap('2026-09');
    expect(questions).toHaveLength(3);
    expect(questions[1]).toContain('writes a number itself');
    expect(questions[1]).toContain('type.name holds a name');
    expect(questions[2]).toContain('quotes words that are not in the facts');
    expect(judged).toContain('krebs macht müde');
    expect(judged + read + questions.join()).not.toMatch(/doctor|4711/);
    expect(questions.join()).not.toMatch(/krebs/);
    expect(questions.join()).not.toMatch(/fixture.manager/i);
    await expect_no_private_name_in_a_writing_step();
    const page = (await pages.inject('/api/wrapped/2026-09')).json<WrappedPage>();
    // The screen that still quotes invented words is not on the page. The character is the first screen.
    expect(page.screens.map(({ lines }) => lines[0]!.text)).toEqual([
      'You are the centurion.',
      'We said it in 6 messages, you in 1 message.',
      'You said no 10 times. We held on twice.',
      'You asked “why is it taking so long” in 3 chats.',
      'You did not care in 4 messages.',
      '[[1]] waits for 60 days.',
    ]);
    // A shared picture says the other words.
    expect(page.names).toEqual([
      ['fixture-manager', 'one Manager'],
      ['“Wait for spring”', 'one job'],
    ]);
  } finally {
    await pages.close();
    await wrapped.close();
  }
});

/** Risk: a slow count holds the page of the months, or the reader that other pages use. A reader runs
 * one read at a time, so a lane that has a count here never answers again. */
async function expect_no_wait_for_a_count(
  services: Parameters<typeof registerArea>[2],
  zone: string,
) {
  const held = new Set<string>();
  const { database } = services;
  const readers = {
    run: (name: ReadName, input: never, lane: string) => {
      if (name === 'wrapped_month') held.add(lane);
      if (held.has(lane)) return new Promise(() => {});
      return Promise.resolve(Buffer.from(answer(database, name, input)));
    },
  } as unknown as DatabaseReaders;
  const wrapped = new WrappedMonths({
    ...{ database, readers, now: () => services.clock.nowUnix() },
    find_writer: async () => ({ writer: null, looking: false, silent: [], able: [] }),
  });
  const app = Fastify();
  installCompatibility(app);
  const with_readers = { ...services, readers };
  for (const routes of [create_wrapped_routes(wrapped), schedule_routes])
    registerArea(app, { prefix: '/api', routes }, with_readers);
  try {
    const shelf = await app.inject(`/api/wrapped?zone=${zone}&shelf=true`);
    expect(shelf.json()).toMatchObject({
      offer: null,
      months: [{ month: '2026-09', type: null, counting: true }],
    });
    expect(held.size).toBe(1);
    expect((await app.inject('/api/schedules')).statusCode).toBe(200);
  } finally {
    await app.close();
    await wrapped.close();
  }
}
