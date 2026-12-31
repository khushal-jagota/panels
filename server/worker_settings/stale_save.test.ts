import { skill_settings_fixture } from '../skills/testing/personal.ts';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Fastify from 'fastify';
import { expect, test } from 'vitest';
import type { AreaServices } from '../core/authority/register.ts';
import { buildClock } from '../core/clock.ts';
import { CHIEF, type PlannerError } from '../core/contracts.ts';
import { createApp } from '../app.ts';
import { loadConfig } from '../core/config.ts';
import { create, fixture, fixture_path, read } from '../tests/ticket_fixture.ts';
import { render_new_skill } from '../skills/logic.ts';
import { definition_from_json, write_definition } from '../worker_types/store.ts';
import { routes as manager_routes } from '../managers/routes.ts';
import { routes as machine_routes } from '../machines/routes.ts';
import { home_machine_id } from '../machines/home.ts';
import { routes } from './routes.ts';
import { routes as editor_routes } from '../proposal_editor/routes.ts';
import { keep_proposal_message } from '../proposal_editor/messages.ts';
import { ChiefResources } from './resource_versions.ts';
import { read_design_files, write_design_files } from '../cli/stage_designs.ts';
import type { Invocation } from '../cli/contracts.ts';
import { read_stage_design } from '../worker_types/stage_designs.ts';
import type { FastifyRequest } from 'fastify';
test('preset saves keep independent model and workflow edits and reject competing or unversioned writes and foreign skill names', async () => {
  const database = fixture();
  const config = loadConfig(undefined, {
    PLAN_DB_PATH: fixture_path(database),
    PLAN_TEST_MODE: '1',
  });
  const personal = skill_settings_fixture(database);
  const app = await createApp(config, {
    database,
    areas: [routes, manager_routes, machine_routes, editor_routes, personal.routes].map((area) => ({
      prefix: '/api',
      routes: area,
    })),
  });
  try {
    await personal.check(app);
    const ticket = create(database, { worker_type: 'research' });
    const url = '/api/worker-types/research';
    const opened = (await app.inject({ url })).json();
    const settings = async () =>
      (await app.inject({ url: '/api/workers/research' })).json().settings;
    const defaults = (await settings()).launch_defaults;
    const next = { ...defaults, employee_launch_model: 'new-model' };
    const pick = (payload: object) =>
      app.inject({ method: 'PUT', url: '/api/workers/research/launch-defaults', payload });
    const save = (payload: object) =>
      app.inject({ method: 'POST', url: '/api/worker-types', payload });
    const question = 'Which sources support the result?';
    const edit = (index: number, instructions: string) => ({
      ...opened,
      stages: opened.stages.map((stage: { instructions: string }, at: number) =>
        at === index ? { ...stage, instructions, review_questions: [question] } : stage,
      ),
    });
    // Regular Staff counts the versions of the guidance itself.
    const with_version = (record: ReturnType<typeof edit>, index: number, version: number) => ({
      ...record,
      stages: record.stages.map((stage: object, at: number) =>
        at === index ? { ...stage, version } : stage,
      ),
    });

    // The second send repeats a save whose answer was lost.
    for (const _ of [1, 2])
      expect((await pick({ ...next, edited_from: defaults })).statusCode).toBe(200);
    await save({ ...edit(0, 'First tab edit'), edited_from: opened });
    const first = await save({ ...edit(0, 'First tab edit'), edited_from: opened });
    expect(first.json()).toEqual({
      ...with_version(edit(0, 'First tab edit'), 0, 2),
      profile: { ...opened.profile, default_model: next.employee_launch_model },
    });
    const guidance = (await settings()).specialist_skill.markdown_body;
    expect(guidance).toContain('First tab edit');
    expect(guidance).not.toContain(question);
    expect(opened.stages[0]).not.toHaveProperty('review_questions');

    const second = edit(1, 'Second tab edit');
    expect((await save(second)).statusCode).toBe(409);
    expect((await save({ ...second, edited_from: opened })).json()).toMatchObject({
      error: { code: 'revision_conflict' },
    });
    expect((await pick(defaults)).statusCode).toBe(409);
    expect((await pick({ ...defaults, edited_from: defaults })).statusCode).toBe(409);
    expect((await app.inject({ url })).json()).toEqual(first.json());
    expect((await settings()).specialist_skill.markdown_body).toBe(guidance);
    expect(read(database, ticket.id).workflow).toEqual(ticket.workflow);
    const saved = first.json();
    expect(
      (await save({ ...saved, guidance: 'Updated guidance.', edited_from: saved })).statusCode,
    ).toBe(200);
    expect((await app.inject({ url })).json().stages[0].review_questions).toEqual([question]);
    expect(read(database, ticket.id).workflow.stages[0]).not.toHaveProperty('review_questions');
    // Risk: a Manager opens a lock on what the memory learned, or The Boss cannot.
    for (const [principal, status] of [
      [{ kind: 'manager', id: 'm_garden' }, 400],
      [CHIEF, 200],
    ] as const) {
      const guidance_app = Fastify();
      guidance_app.setErrorHandler((error: PlannerError, _request, reply) =>
        reply.code(error.statusCode).send(error.message),
      );
      guidance_app.register(routes, {
        database,
        config,
        clock: buildClock(config),
        identity: () => ({ principal, conversationId: null }),
      } as unknown as AreaServices);
      const lock = await guidance_app.inject({
        method: 'PUT',
        url: '/worker-types/research/learning/lock',
        payload: { stage: opened.stages[0].id, locked: true },
      });
      expect(lock.statusCode).toBe(status);
      await guidance_app.close();
    }
    // Skills, machines and the models of the Chief and new Managers follow the same rule. An agent or a
    // command sends no `edited_from`, and its save must still work.
    database.write((tx) =>
      tx.run(
        'INSERT INTO manager_launch_defaults(singleton,employee_backend,employee_launch_model,employee_launch_reasoning_effort) VALUES (1,?,?,?)',
        [
          defaults.employee_backend,
          defaults.employee_launch_model,
          defaults.employee_launch_reasoning_effort,
        ],
      ),
    );
    for (const employee_backend of ['codex_cloud', 'claude_cloud']) {
      const payload = { ...defaults, employee_backend };
      expect(
        (await pick({ ...payload, edited_from: (await settings()).launch_defaults })).statusCode,
      ).toBe(200);
      for (const url of ['/api/managers/launch-defaults', '/api/managers/chief/launch-defaults']) {
        const response = await app.inject({ method: 'PUT', url, payload });
        expect(response.json()).toMatchObject({
          error: { message: expect.stringContaining('only run Workers') },
        });
      }
      const current = (await app.inject({ url })).json();
      const reviewer = employee_backend + '/model/';
      for (const change of [
        { reviewer },
        {
          ownership_mode: 'command',
          command: {
            text: 'npm test',
            time_limit_seconds: 600,
            secret_names: [],
            safe_to_rerun: false,
          },
          after_fail: [{ label: 'Fix', reviewer }],
        },
      ]) {
        const stages = current.stages.map((s: object, i: number) =>
          i === 1 ? { ...s, ...change } : s,
        );
        const response = await save({ ...current, stages, edited_from: current });
        expect(response.json()).toMatchObject({
          error: { message: expect.stringContaining('only run Workers') },
        });
      }
    }
    expect(
      (await pick({ ...next, edited_from: (await settings()).launch_defaults })).statusCode,
    ).toBe(200);
    database.write((tx) =>
      tx.run("UPDATE manager_launch_defaults SET employee_backend='codex_cloud'"),
    );
    expect((await app.inject('/api/managers/launch-defaults')).json().employee_backend).toBe(
      'codex_cloud',
    );
    const inherited = await app.inject({
      method: 'POST',
      url: '/api/managers',
      payload: { title: 'Books', frame: 'Books' },
    });
    expect(inherited.json()).toMatchObject({
      error: { message: expect.stringContaining('only run Workers') },
    });
    const machine_id = database.read(home_machine_id);
    const machine = `/api/machines/${machine_id}`;
    const model = (name: string) => ({ ...defaults, employee_launch_model: name });
    for (const [method, target, thing, detail, make] of [
      [
        'PATCH',
        '/api/skills/panels-manager',
        'skill',
        { skill_name: 'panels-manager', field: 'markdown_body' },
        (text: string) => ({ markdown_body: `\n${text}\n` }),
      ],
      [
        'PATCH',
        '/api/skills/panels-manager',
        'skill',
        { skill_name: 'panels-manager', field: 'description' },
        (text: string) => ({ description: text }),
      ],
      ['PATCH', machine, 'machine', { machine_id, field: 'name' }, (name: string) => ({ name })],
      ['PUT', '/api/managers/chief/launch-defaults', 'model choice', {}, model],
      ['PUT', '/api/managers/launch-defaults', 'model choice', {}, model],
    ] as const) {
      const send = (payload: object) => app.inject({ method, url: target, payload });
      expect((await send(make('opened'))).statusCode, target).toBe(200);
      // The second send repeats a save whose answer was lost.
      for (const _ of [1, 2])
        expect((await send({ ...make('newer'), edited_from: make('opened') })).statusCode).toBe(
          200,
        );
      const late = await send({ ...make('late'), edited_from: make('opened') });
      expect(late.statusCode, target).toBe(409);
      // The web and the iPhone read this exact refusal.
      expect(late.json()).toEqual({
        error: {
          code: 'revision_conflict',
          message: `This ${thing} changed since you opened it. Reload it to see the saved version, then make your edit again.`,
          detail,
        },
      });
      // The save from the current version works only if the refused save changed nothing.
      expect((await send({ ...make('next'), edited_from: make('newer') })).statusCode).toBe(200);
    }
    const boss_settings = (await app.inject('/api/managers/chief/settings')).json();
    expect((await app.inject('/api/managers/chief/launch-defaults')).json()).toEqual(
      boss_settings.launch_defaults,
    );
    // An old color does not stop a new name, and the name stays.
    for (const payload of [
      { color: 'sand', edited_from: { color: 'jade' } },
      { name: 'Renamed', edited_from: { name: 'next' } },
    ])
      expect((await app.inject({ method: 'PATCH', url: machine, payload })).json()).toMatchObject({
        color: 'sand',
      });
    // A save of the description adds the outer blank lines to the body. That is not another edit.
    const source_text = '---\nname: panels-manager\ndescription: Old\n---\nBody';
    const skills = [{ name: 'panels-manager', source_text }];
    await app.inject({ method: 'POST', url: '/api/skills/apply', payload: { skills } });
    for (const payload of [
      { description: 'New', edited_from: { description: 'Old' } },
      { markdown_body: 'New', edited_from: { markdown_body: 'Body' } },
    ])
      expect(
        (await app.inject({ method: 'PATCH', url: '/api/skills/panels-manager', payload }))
          .statusCode,
      ).toBe(200);

    for (const key of ['/api/workers', '/api/skills']) {
      const body = database.read((sql) =>
        new ChiefResources().capture(sql, {} as FastifyRequest, key)!.read(),
      );
      expect(JSON.parse(JSON.stringify(body)), key).toEqual(
        (await app.inject({ url: key })).json(),
      );
    }

    // A type owns its skill text, so a save must not take the skill of another type, a shared skill,
    // or the skill that a deleted type left behind. The name is also a folder, so another spelling
    // must not reach the same file.
    const stored = async (url: string) => (await app.inject({ url })).json();
    const { profile, ...rest } = await stored('/api/worker-types/coding');
    const invented = (specialist_skill: string) => ({
      ...rest,
      worker_type: 'invented',
      guidance: 'Invented guidance.',
      profile: { ...profile, specialist_skill },
    });
    const refused = async (skill_name: string, reason: string, payload: object) => {
      const [types, skills] = [await stored('/api/worker-types'), await stored('/api/skills')];
      const response = await save(payload);
      expect(response.statusCode, skill_name).toBe(400);
      expect(response.json().error).toMatchObject({ code: 'validation', detail: { skill_name } });
      expect(response.json().error.message).toContain(reason);
      expect(await stored('/api/worker-types')).toEqual(types);
      expect(await stored('/api/skills')).toEqual(skills);
    };

    await app.inject({ method: 'DELETE', url: '/api/worker-types/debugging' });
    for (const name of ['panels-worker-coding', 'panels-worker', 'panels-worker-debugging'])
      await refused(name, 'is taken', invented(name));
    for (const name of ['x/../panels-worker', 'Panels-Worker'])
      await refused(name, 'lowercase letters', invented(name));

    const created = await save(invented('invented-skill'));
    expect(created.statusCode).toBe(200);
    const own = created.json();
    for (const [name, reason] of [
      ['panels-worker', 'is taken'],
      ['./panels-worker', 'lowercase letters'],
    ])
      await refused(name, reason, { ...invented(name), edited_from: own });
    const own_edit = { ...own, guidance: 'Edited guidance.', edited_from: own };
    expect((await save(own_edit)).statusCode).toBe(200);
    expect((await stored('/api/skills/invented-skill')).markdown_body).toContain(
      'Edited guidance.',
    );

    // Risk: the files of a Worker type lose its parts or its look on the way to another Regular Staff, a
    // later save drops them, or a record without its HTML gives cards that nobody can draw.
    const drawn = '<h1>{{answer}}</h1>';
    const with_card = async () => {
      const now = await stored('/api/worker-types/invented');
      return { now, card: now.stages[1] as { structure: object[]; design: { html: string } } };
    };
    const { now: bare } = await with_card();
    const structure = [{ id: 'answer', kind: 'text', label: 'Answer', guidance: 'One line.' }];
    const put = (record: any, change: object, edited_from: object | null = record) =>
      save({
        ...record,
        stages: record.stages.map((s: object, i: number) => (i === 1 ? { ...s, ...change } : s)),
        ...(edited_from && { edited_from }),
      });
    expect((await put(bare, { structure, design: { html: drawn } })).statusCode).toBe(200);
    const { now: carded, card } = await with_card();
    expect(card.structure).toEqual(structure);
    expect(card.design.html).toMatch(/^[0-9a-f]{64}$/);
    const other_part = await put(carded, { structure: [{ ...structure[0], id: 'other' }] });
    expect(other_part.json().error.message).toContain('{{answer}} is not a name');
    await app.inject({
      method: 'PUT',
      url: '/api/workers/invented/launch-defaults',
      payload: next,
    });
    expect((await with_card()).card).toEqual(card);
    const folder = join(dirname(fixture_path(database)), 'copy');
    const write_copy = (record: Record<string, any>) =>
      write_design_files(
        record,
        folder,
        async (sha256) => database.read((sql) => read_stage_design(sql, sha256)!),
        (message) => {
          throw new Error(message);
        },
      );
    const { now: kept_type } = await with_card();
    await expect(
      write_copy({ ...kept_type, stages: [{ id: '../x', design: card.design }] }),
    ).rejects.toThrow('cannot be the name of a file');
    const [file] = await write_copy(kept_type);
    const copy = JSON.parse(readFileSync(file!, 'utf8'));
    expect(copy.stages[1].design).toEqual({ html: `@${copy.stages[1].id}.html` });
    await app.inject({ method: 'DELETE', url: '/api/worker-types/invented' });
    await app.inject({ method: 'DELETE', url: '/api/skills/invented-skill' });
    database.write((tx) => tx.run('DELETE FROM stage_designs'));
    expect((await put(copy, { design: card.design }, null)).json().error.message).toContain(
      'Send its HTML file too',
    );
    await read_design_files({ values: { input_json: file } } as unknown as Invocation, copy.stages);
    expect((await save(copy)).statusCode).toBe(200);
    // A type that comes from another place starts to count again.
    expect((await with_card()).card).toEqual({ ...card, version: undefined });
    expect(database.read((sql) => read_stage_design(sql, card.design.html))).toBe(drawn);

    // Risk: an answer of The Boss replaces an edit that the User made after The Boss read the stage,
    // is shown without its change, or runs twice. It can change this stage only.
    const { now: asked_about } = await with_card();
    const asked = asked_about.stages[1].id;
    for (const message_id of ['ask', 'unsure'])
      database.write((tx) =>
        keep_proposal_message(tx, {
          message_id,
          place: { worker_type: 'invented', stage: asked },
          content: [{ piece: 'text', text: 'Call it Result' }],
          now: 5,
        }),
      );
    const reply = (id: string, payload: object) =>
      app.inject({ method: 'POST', url: `/api/proposal-messages/${id}/answer`, payload });
    const messages = async () =>
      (await stored('/api/worker-types/invented/proposal-messages')).messages;
    // The turn of The Boss with the second message ended without an answer.
    database.write((tx) => {
      tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,
        identity_environment_variables,created_at) VALUES('talk','codex','x','full',2,'[]',1)`);
      const prompt = {
        text: 'Call it Result',
        sender_label: 'You',
        mode: 'queue',
        sender_message_id: 'unsure',
        sender: { kind: 'owner', id: 'owner' },
        recipient: { kind: 'chief', id: 'chief' },
      };
      for (const [sequence, kind, payload] of [
        [1, 'prompt', prompt],
        [2, 'turn_ended', { ending: 'completed' }],
      ] as const)
        tx.run('INSERT INTO conversation_events VALUES(?,?,?,?,6)', [
          'talk',
          sequence,
          kind,
          JSON.stringify(payload),
        ]);
      tx.run(`INSERT INTO messages(message_id,conversation_id,recipient_kind,recipient_id,sender_kind,sender_id,
        target,state,attempt_id,outcome) VALUES('unsure','talk','chief','chief','owner','owner','talk','delivered',
        'first','{"fate":"started"}')`);
    });
    expect((await messages()).map((one: { state: string }) => one.state)).toEqual([
      'waiting',
      'no_answer',
    ]);
    const seen = await stored('/api/proposal-messages/ask');
    expect(seen).toMatchObject({ stage: asked, structure, design: card.design });
    const renamed = [{ ...structure[0], label: 'Result' }];
    const change = { structure: renamed, design: card.design, version: seen.version };
    const edited = [{ ...structure[0], guidance: 'Two lines.' }];
    expect((await put(asked_about, { structure: edited })).statusCode).toBe(200);
    const stale = await reply('ask', { answer: 'Done.', change });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.message).toContain('panels structure show ask');
    expect((await messages())[0]).toMatchObject({ answer: null, change: null, state: 'waiting' });
    const { version } = await stored('/api/proposal-messages/ask');
    const broken = await reply('ask', {
      answer: 'Done.',
      change: { ...change, version, structure: [{}] },
    });
    expect(broken.statusCode).toBe(400);
    expect((await with_card()).card.structure).toEqual(edited);
    expect(
      (await reply('ask', { answer: 'Done.', change: { ...change, version } })).statusCode,
    ).toBe(200);
    expect((await reply('unsure', { answer: 'Which one?' })).json().saved).toBe(false);
    const { now: answered } = await with_card();
    expect(answered).toEqual({
      ...asked_about,
      stages: asked_about.stages.map((s: object, i: number) =>
        i === 1 ? { ...s, structure: renamed, version: 3 } : s,
      ),
    });
    expect(await messages()).toMatchObject([
      {
        message_id: 'ask',
        state: 'answered',
        answer: 'Done.',
        change: {
          before: { structure: edited, design: card.design },
          after: { structure: renamed, design: card.design },
        },
      },
      { message_id: 'unsure', state: 'answered', answer: 'Which one?', change: null },
    ]);
    expect((await reply('ask', { answer: 'Again.' })).json().error.message).toContain(
      'already has an answer',
    );
    await app.inject({ method: 'DELETE', url: '/api/proposal-messages/ask' });
    expect((await reply('ask', { answer: 'Late.' })).statusCode).toBe(404);

    // Homes can hold a name from before the rule.
    const old_record = { ...invented('Old-Skill'), worker_type: 'old' };
    database.write((tx) => {
      const source = render_new_skill('Old-Skill', 'Old', 'Body');
      tx.run('INSERT INTO managed_skills VALUES (?, ?, 0)', ['Old-Skill', source]);
      write_definition(tx, definition_from_json(JSON.stringify(old_record)), 0);
    });
    const old = await stored('/api/worker-types/old');
    const kept = await save({ ...old, guidance: 'Edited guidance.', edited_from: old });
    expect(kept.statusCode).toBe(200);
    await refused('old-skill', 'is taken', { ...invented('old-skill'), worker_type: 'new' });
  } finally {
    await personal.close();
    await app.close();
  }
});
