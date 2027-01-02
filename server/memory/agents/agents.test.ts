import { readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import type { AccountLimit } from '../../conversation/backends/contracts.ts';
import { parse_backend_instance_id } from '../../drivers/core/identity.ts';
import { AgentAnswerRefused, type AgentQuestion } from '../../drivers/core/question.ts';
import { MemoryAgents, question_group, type MemoryAgentsOptions } from './agents.ts';

const key = parse_backend_instance_id;
/** Invented agents, each with its list of models. An agent with no answer is at its limit. */
function agents(
  question_folder: string,
  lists: Record<
    string,
    {
      models: string[];
      /** True, or the models that answer. */
      answers?: boolean | string[];
      /** What is used up when it does not answer. */
      limit?: AccountLimit;
      signed_out?: boolean;
      keeps_its_tools?: boolean;
      /** A one-question driver. Null when the server has no key for it. */
      key?: string | null;
      asked_with?: (tools: AgentQuestion['tools'], web?: boolean) => void;
    }
  >,
  limit?: 4 | 12,
) {
  const asked: [string, string][] = [];
  const manifest_of = (name: string) => ({
    memory: {
      small_model_family: 'tiny',
      middle_model_family: 'large',
      deep_model_family: 'deep',
      works_without_other_tools: !lists[name]!.keeps_its_tools,
      ...(lists[name]!.key !== undefined && { one_question_arguments: ['--once'] }),
    },
    executable: { name, override_environment_name: 'PROGRAM' },
    launcher_environment_names: ['PROGRAM', 'KEY'],
  });
  const memory = new MemoryAgents(
    {
      backend_ids: Object.keys(lists).map(key),
      driver_of: (name: string) => ({
        client: { label: name.toUpperCase() },
        manifest: manifest_of(name),
      }),
      snapshot: async (name: string) => ({
        backend_key: name,
        installed: true,
        identity: { status: lists[name]!.signed_out ? 'unauthenticated' : 'authenticated' },
        available_models: lists[name]!.models.map((model_id) => ({ model_id })),
      }),
      accounts: (name: string) => [{ account_id: name, name: 'Personal', is_default: true }],
      machine: async () => ({
        account(name: string) {
          return this.drivers.find(({ instance_id }) => instance_id === name);
        },
        drivers: Object.keys(lists).map((name) => ({
          instance_id: name,
          manifest: manifest_of(name),
          host: {
            executable: name,
            panels_server_url: 'http://example.test',
            environment: {
              PROGRAM: name,
              KEY: lists[name]!.key,
              REGULAR_STAFF_ACTOR: 'owner',
              REGULAR_STAFF_TOKEN: 'example',
            },
          },
          executor: {
            answer_question: async (_host: unknown, { model, tools, web }: AgentQuestion) => {
              expect(_host).toMatchObject({
                panels_server_url: '',
                environment: { PROGRAM: name },
              });
              expect(_host).not.toHaveProperty('environment.REGULAR_STAFF_ACTOR');
              expect(_host).not.toHaveProperty('environment.REGULAR_STAFF_TOKEN');
              asked.push([name, model]);
              await lists[name]!.asked_with?.(tools, web);
              const { answers } = lists[name]!;
              if (!answers || (answers !== true && !answers.includes(model)))
                throw new AgentAnswerRefused('usage_limit', 'limit', lists[name]!.limit);
              return { text: `from ${name}`, input_tokens: 1, output_tokens: 1 };
            },
          },
        })),
      }),
      question_folder,
      tools: {
        commands: async () =>
          ['search', 'new_command', 'put_page'].map((name) => ({
            name,
            description: 'Finds',
            input_schema: {},
          })),
        use: async (name: string, input: { items?: string[] }) => ({
          is_error: false,
          text: input.items?.join(' ') ?? `${name} was used`,
          notices: [],
        }),
        skills_folder: join(question_folder, 'skills'),
      },
    } as unknown as MemoryAgentsOptions,
    limit,
  );
  return { memory, asked };
}

// Risk: a question goes to the wrong one of two agents, or its limit counts for the other one.
// Risk: the setup names the wrong agent when one does not answer.
// Risk: the date of an old build counts as a version, so a new model never takes over.
test('the newest model is found by its version, and each of two agents answers for its own model', async () => {
  const family = agents('', {
    first: { models: ['tiny-5-20260901', 'tiny-5-5', 'tiny-4-9', 'large-10', 'large-9-5'] },
  });
  expect(await family.memory.options()).toMatchObject([
    { newest_small_model: 'tiny-5-5', newest_middle_model: 'large-10' },
  ]);

  const folder = mkdtempSync(join(tmpdir(), 'memory-agents-'));
  // Writing starts with the middle family. A saved choice of the newest deep model stays.
  for (const chosen of [false, true]) {
    const seen_web: Array<boolean | undefined> = [];
    const route = agents(folder, {
      first: {
        models: ['large-1', 'large-2', 'deep-1', 'deep-2'],
        answers: true,
        asked_with: (_tools, web) => void seen_web.push(web),
      },
    });
    const first = key('first');
    await route.memory.run(
      () => ({
        small: null,
        middle: { backend_key: first, account_id: first, model_id: 'large-1' },
        ...(chosen && { deep: { backend_key: first, account_id: first, model_id: null } }),
      }),
      {
        size: 'large',
        uses_memory: false,
        ...(chosen ? { web: true } : {}),
        text: 'Synthesize.',
        signal: AbortSignal.timeout(5000),
      },
    );
    expect(route.asked).toEqual([['first', chosen ? 'deep-2' : 'large-2']]);
    expect(seen_web).toEqual([chosen ? true : undefined]);
    await route.memory.stop();
  }
  const { memory, asked } = agents(folder, {
    first: { models: ['shared-1', 'silent-1'], answers: ['shared-1'] },
    second: { models: ['shared-1'], signed_out: true },
    third: { models: ['other-1'] },
    fourth: { models: ['tiny-4'], answers: true, key: 'secret' },
    fifth: { models: ['tiny-5', 'deep-4', 'deep-5'], answers: true, key: null },
  });
  try {
    const { models, problem } = await memory.models({
      small: { backend_key: key('first'), account_id: key('first'), model_id: 'shared-1' },
      middle: { backend_key: key('second'), account_id: key('second'), model_id: 'shared-1' },
    });
    expect(problem).toEqual({ kind: 'signed_out', agent_label: 'SECOND' });
    const { address, key: pass } = await memory.start();
    const ask = async (model: string, authorization = `Bearer ${pass}`) => {
      const response = await fetch(`${address}/chat/completions`, {
        method: 'POST',
        headers: { authorization },
        body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Hello' }] }),
      });
      return { status: response.status, body: await response.json() };
    };
    const small = await ask(models!.small.name);
    expect(small.body.choices[0].message.content).toBe('from first');
    expect((await ask(models!.middle.name)).status).toBe(429);
    expect((await ask(models!.small.name, 'Bearer false')).status).toBe(403);
    expect(asked).toEqual([
      ['first', 'shared-1'],
      ['second', 'shared-1'],
    ]);
    // Both kinds of driver use the same question limit.
    const { models: started } = await memory.models({
      small: { backend_key: key('fourth'), account_id: key('fourth'), model_id: 'tiny-4' },
      middle: { backend_key: key('fifth'), account_id: key('fifth'), model_id: 'tiny-5' },
    });
    expect(started?.small).toEqual({ name: 'tiny-4' });
    expect(started?.middle).toEqual({ name: 'tiny-5' });
    // Without a model of the middle family, writing uses the memory model.
    expect(started?.deep).toEqual({ name: 'tiny-5' });
    const custom = await memory.models({
      small: { backend_key: key('fourth'), account_id: key('fourth'), model_id: 'tiny-4' },
      middle: { backend_key: key('fifth'), account_id: key('fifth'), model_id: 'tiny-5' },
      deep: { backend_key: key('fifth'), account_id: key('fifth'), model_id: 'deep-4' },
      subagent: { backend_key: key('fourth'), account_id: key('fourth'), model_id: 'tiny-4' },
    });
    await memory.run(
      () => ({
        small: null,
        middle: { backend_key: key('fourth'), account_id: key('fourth'), model_id: 'tiny-4' },
        deep: { backend_key: key('fifth'), account_id: key('fifth'), model_id: 'deep-4' },
      }),
      {
        size: 'large',
        uses_memory: false,
        text: 'Write the page.',
        signal: AbortSignal.timeout(5000),
      },
    );
    expect(asked.at(-1)).toEqual(['fifth', 'deep-4']);
    expect(custom.models).toMatchObject({ deep: { name: 'deep-4' }, subagent: { name: 'tiny-4' } });
    expect((await ask('tiny-5')).body.choices[0].message.content).toBe('from fifth');
    expect((await ask('tiny-4')).body.choices[0].message.content).toBe('from fourth');
    const checked = (middle: string, model_id: string) =>
      memory.check({
        small: { backend_key: key('first'), account_id: key('first'), model_id: 'shared-1' },
        middle: { backend_key: key(middle), account_id: key(middle), model_id },
      });
    expect(await checked('first', 'shared-1')).toBe(null);
    expect(await checked('first', 'silent-1')).toEqual({
      kind: 'did_not_answer',
      agent_label: 'FIRST',
    });
    expect(await checked('third', 'other-1')).toEqual({
      kind: 'did_not_answer',
      agent_label: 'THIRD',
    });
    await a_used_up_account_has_room_again(folder);
  } finally {
    await memory.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});

/** Risk: the memory waits on after the reset, or asks a used-up account each minute. */
async function a_used_up_account_has_room_again(folder: string) {
  let now = Date.parse('2026-03-01T12:00:00Z');
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  const limit = { resets_at: '2026-03-01T12:05:00.000Z', this_model_only: false };
  const first = { models: ['tiny-1'], answers: false, limit };
  const { memory, asked } = agents(folder, { first });
  const choice = { backend_key: key('first'), account_id: 'first', model_id: 'tiny-1' };
  const choices = { small: choice, middle: choice };
  const waits = () => memory.waits_for_room(choices, AbortSignal.timeout(5000));
  const wait_minutes = (minutes: number) => {
    now += minutes * 60_000;
    return waits();
  };
  try {
    expect(await waits()).toBe(false);
    const in_use = memory.in_use(choices);
    expect(await memory.check(choices)).toMatchObject({
      kind: 'usage_limit',
      said: expect.stringContaining('FIRST is at its usage limit.'),
    });
    expect(memory.times_used_up).toBe(1);
    expect(await wait_minutes(4)).toBe(true);
    expect(asked).toHaveLength(1);
    // The reset came, and the account has no room yet. The next look waits its full time.
    expect(await wait_minutes(1)).toBe(true);
    expect(asked).toHaveLength(2);
    expect(await wait_minutes(14)).toBe(true);
    expect(asked).toHaveLength(2);
    expect(memory.in_use(choices)).toBe(in_use);
    first.answers = true;
    expect(await wait_minutes(1)).toBe(false);
    expect(asked).toHaveLength(3);
    expect(memory.in_use(choices)).not.toBe(in_use);
    expect((await memory.models(choices)).problem).toBeNull();
  } finally {
    clock.mockRestore();
    await memory.stop();
  }
}

// Risk: a text from outside brings an agent of the memory to another file or command of this machine.
// Risk: the agents share one address, and one request changes the answer to the next one.
test('an agent that works in the memory has only the commands and the skills', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'memory-agents-'));
  mkdirSync(join(folder, 'skills/ingest'), { recursive: true });
  writeFileSync(join(folder, 'skills/ingest/SKILL.md'), 'How to file.');
  writeFileSync(join(folder, 'secret'), 'A secret.');
  const turns: object[] = [];
  let given: AgentQuestion['tools'];
  let active = 0,
    peak = 0;
  const started = Promise.withResolvers<void>();
  let nested = false;
  const busy = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const { memory } = agents(folder, {
    first: {
      models: ['large-1'],
      answers: true,
      asked_with: async (tools) => {
        peak = Math.max(peak, ++active);
        if (nested) {
          if (tools) {
            if (active === 3) busy.resolve();
            await release.promise;
          }
          active--;
          return;
        }
        if (tools) given = tools;
        else turns.push(question_group.getStore()!);
        started.resolve();
        await finish.promise;
        active--;
      },
    },
    second: { models: ['large-1'], keeps_its_tools: true },
  });
  try {
    expect((await memory.options()).map(({ backend_key }) => backend_key)).toEqual(['first']);
    const running = memory.run(
      () => ({
        small: null,
        middle: { backend_key: key('first'), account_id: key('first'), model_id: null },
      }),
      {
        size: 'middle',
        text: 'File it.',
        uses_memory: true,
        pictures: [{ mimeType: 'image/png', data: 'YWJj' }],
        signal: AbortSignal.timeout(5000),
      },
    );
    await started.promise;
    const workers = Array.from({ length: 8 }, (_, id) => ({ id }));
    const batch = workers.map((worker) =>
      question_group.run(worker, async () => {
        for (let part = 0; part < 14; part++)
          await memory.run(
            () => ({
              small: { backend_key: key('first'), account_id: key('first'), model_id: 'large-1' },
              middle: null,
            }),
            {
              size: 'small',
              text: part + ' Garden notes. '.repeat(1900),
              uses_memory: false,
              signal: AbortSignal.timeout(5000),
            },
          );
      }),
    );
    const call = async (name: string, input: object, pass = given!.pass) => {
      const response = await fetch(given!.address, {
        method: 'POST',
        headers: { authorization: `Bearer ${pass}` },
        body: JSON.stringify({
          id: 1,
          method: 'tools/call',
          params: { name, arguments: input },
        }),
      });
      return response.ok ? (await response.json()).result : response.status;
    };
    const ok = (text: string) => ({ isError: false, content: [{ type: 'text', text }] });
    expect(await call('view_picture', { number: 1 })).toEqual({
      content: [{ type: 'image', mimeType: 'image/png', data: 'YWJj' }],
    });
    expect(await call('use_command', { name: 'search', input: {} })).toEqual(ok('search was used'));
    expect(
      await call('use_command', {
        name: 'search',
        input: {
          items: ['@\u2060fern', 'fern@\u2060example.org', 'https://example.org/@\u2060fern'],
        },
      }),
    ).toEqual(ok('@fern fern@example.org https://example.org/@fern'));
    expect(await call('read_skill', { path: 'skills/ingest/SKILL.md' })).toEqual(
      ok('How to file.'),
    );
    expect(await call('read_skill', { path: 'docs/GBRAIN_RECOMMENDED_SCHEMA.md' })).toMatchObject(
      ok(expect.stringContaining('Compiled Truth + Timeline')),
    );
    const chosen = readFileSync(
      new URL('../../../scripts/gbrain-reading.txt', import.meta.url),
      'utf8',
    )
      .trim()
      .split('\n');
    const index = readFileSync(new URL('docs/guides.txt', import.meta.url), 'utf8').split('\n');
    expect(index).toEqual(expect.arrayContaining(chosen));
    const guide = 'docs/guides/search-modes.md';
    expect(await call('read_skill', { path: 'docs/guides.txt' })).toMatchObject(
      ok(expect.stringContaining(guide)),
    );
    expect(await call('read_skill', { path: guide })).toMatchObject(
      ok(expect.stringContaining('# Search Modes')),
    );
    expect(await call('read_skill', { path: 'docs/guides/absent.md' })).toMatchObject({
      isError: true,
      content: [{ text: 'This guide is not shipped with Regular Staff' }],
    });
    expect(await call('read_skill', { path: 'docs/guides/setup.md' })).toMatchObject({
      isError: false,
    });
    for (const path of [
      'docs/guides/../guides/search-modes.md',
      'docs/../secret',
      '../secret',
      'skills/../../secret',
      join(folder, 'secret'),
    ])
      expect(await call('read_skill', { path })).toMatchObject({ isError: true });
    expect(await call('list_commands', {})).toEqual(
      ok('search: Finds\nnew_command: Finds\nput_page: Finds'),
    );
    expect(await call('use_command', { name: 'submit_job' })).toMatchObject({ isError: true });
    expect(await call('list_commands', {}, 'false')).toBe(403);

    const { hostname, port, pathname } = new URL(given!.address);
    const send = async (body: string, length: number) => {
      const socket = connect(Number(port), hostname);
      await once(socket, 'connect');
      socket.write(
        `POST ${pathname} HTTP/1.1\r\nhost: x\r\nauthorization: Bearer ${given!.pass}\r\ncontent-length: ${length}\r\n\r\n${body}`,
      );
      return socket;
    };
    const cut = await send('{"id":', 100);
    await new Promise((resolve) => setTimeout(resolve, 50));
    cut.destroy();
    const [answer] = (await once(await send('words', 5), 'data')) as [Buffer];
    expect(answer.toString()).toContain(' 500 ');
    expect(await call('read_skill', { path: 'skills/ingest/SKILL.md' })).toEqual(
      ok('How to file.'),
    );
    finish.resolve();
    await Promise.all([running, ...batch]);
    expect(peak).toBe(4);
    expect(turns.length).toBeGreaterThan(100);
    let concurrent = 0,
      highest = 0;
    const separate = agents(
      folder,
      {
        first: {
          models: ['large-1'],
          answers: true,
          asked_with: async () => {
            highest = Math.max(highest, ++concurrent);
            await new Promise((resolve) => setImmediate(resolve));
            concurrent--;
          },
        },
      },
      12,
    );
    try {
      await Promise.all(
        workers.concat(workers).map(() =>
          separate.memory.run(
            () => ({
              small: { backend_key: key('first'), account_id: key('first'), model_id: 'large-1' },
              middle: null,
            }),
            {
              size: 'small',
              text: 'Read.',
              uses_memory: false,
              signal: AbortSignal.timeout(5000),
            },
          ),
        ),
      );
      expect(highest).toBe(12);
    } finally {
      await separate.memory.stop();
    }
    expect(new Set(turns.slice(3, 11)).size).toBe(8);
    expect(await call('list_commands', {})).toBe(403);
    nested = true;
    const choice = { backend_key: key('first'), account_id: key('first'), model_id: 'large-1' };
    const choices = { small: choice, middle: choice };
    const filings = Array.from({ length: 4 }, () =>
      memory.run(() => choices, {
        size: 'middle',
        text: 'Write.',
        uses_memory: true,
        signal: AbortSignal.timeout(5000),
      }),
    );
    await busy.promise;
    try {
      expect(await memory.check(choices)).toBeNull();
      expect(peak).toBe(4);
    } finally {
      release.resolve();
      await Promise.all(filings);
    }
  } finally {
    await memory.stop();
    rmSync(folder, { recursive: true, force: true });
  }
});
