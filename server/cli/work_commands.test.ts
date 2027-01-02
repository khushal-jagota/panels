import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { run } from './main.ts';
import * as http from './http.ts';
import { CHOICES_SCHEMA } from '../memory/routes.ts';
import { parse_numeric_json } from '../core/http/numeric_json.ts';
import { AGENT_STATUS_WORDS } from '../tickets/logic/agent_status_words.ts';

const SERVER = { REGULAR_STAFF_SERVER_URL: 'http://127.0.0.1:19020', REGULAR_STAFF_ACTOR: '' };
const complete_page = (count: number) => ({
  return_count: count,
  match_count: count,
  omitted_before: 0,
  omitted_after: 0,
  complete: true,
  next_offset: null,
});

// The CLI transport keeps wire numbers as exact markers, but a search result must still print a
// usable UTC time.
test('search commands print usable numbers and follow-up commands', async () => {
  const request = vi.spyOn(http, 'send').mockResolvedValue(
    parse_numeric_json(
      JSON.stringify({
        messages: [
          {
            conversation_id: 'ticket-session',
            sequence: 25,
            created_at: 86400,
            title: 'Release notes',
            sender_label: 'User',
            excerpt: 'A new release.',
          },
        ],
        next_cursor: 'next-page',
      }),
    ),
  );
  try {
    const output = await run(
      [
        'conversation',
        'search',
        '--query',
        'release',
        '--from',
        'owner',
        '--sort',
        'newest',
        '--cursor',
        'prior-page',
      ],
      SERVER,
    );
    expect(request.mock.lastCall?.slice(1)).toEqual([
      'GET',
      '/api/conversation/search',
      {
        params: {
          query: 'release',
          from: 'owner',
          sort: 'newest',
          cursor: 'prior-page',
          limit: 30,
        },
      },
    ]);
    expect(output).toMatchObject({ exit_code: 0, stderr: '' });
    expect(output.stdout).toContain('1970-01-02T00:00:00.000Z  Release notes  ·  User');
    expect(output.stdout).toContain('ticket-session #25');
    expect(output.stdout).toContain('--cursor next-page');

    request.mockResolvedValueOnce(
      parse_numeric_json(
        JSON.stringify({
          services: [
            {
              name: 'Dropbox',
              service: 'dropbox',
              accounts: [],
              more: 12,
              tools: [{ tool: 'list_folder', description: 'List files.' }],
            },
          ],
        }),
      ),
    );
    const result = await run(['service', 'search', 'list files'], SERVER);
    expect(result.stdout).toContain(
      "12 more tools · staff service search 'list files' --service dropbox",
    );
    expect(result.stdout).toContain("staff service request dropbox --reason 'list files'");
    expect(request).toHaveBeenCalledWith(expect.anything(), 'GET', '/api/connections/search', {
      params: { query: 'list files' },
    });
  } finally {
    request.mockRestore();
  }
});

// Risk: the list sends a removed filter or the wrong scope, or hides what it left out.
test('ticket list sends scope, needs, and Manager kind and says what it did not show', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-07-04T12:00:02Z'));
  const base = {
    id: 't_recap',
    stage: 'needs_implementation',
    title: 'Recap',
    machine_id: 'mac',
    blocked: false,
    ticket_status: 'agent_owned',
    agent_state: 'idle',
  };
  const request = vi.spyOn(http, 'send').mockResolvedValue({
    tickets: [
      {
        ...base,
        needs: 'agent_approval',
        ceiling_holder: { kind: 'chief', id: 'chief' },
        recap: 'Current\nrecap',
        recap_updated_at: Math.trunc(Date.now() / 1000),
        recap_stage_changed: true,
      },
      { ...base, needs: 'owner_approval', recap: 'Older recap', recap_updated_at: null },
      { ...base, needs: 'working', recap: ' ', recap_updated_at: null },
    ],
    page: { ...complete_page(3), not_shown: { backlog: 9, done: 104 } },
  });
  try {
    const output = await run(
      ['ticket', 'list', '--chief', '--needs', 'owner_approval', '--needs', 'working'],
      SERVER,
    );
    expect(output).toMatchObject({ exit_code: 0, stderr: '' });
    expect(request.mock.lastCall?.slice(1)).toEqual([
      'GET',
      '/api/tickets',
      {
        params: {
          detail: 'summary',
          scope: 'live',
          needs: ['owner_approval', 'working'],
          manager_kind: 'chief',
          limit: 30,
          offset: 0,
        },
      },
    ]);
    expect(output.stdout.split('\n').slice(0, 6)).toEqual([
      'Recap',
      '  Current recap (recap 0s old, stage changed since)',
      `  ticket_status: ${AGENT_STATUS_WORDS.worker_owned} | Worker: idle`,
      '  machine_id: mac | blocked: false',
      '  stage: needs_implementation | needs: Needs Manager review',
      '  id: t_recap',
    ]);
    expect(output.stdout).toContain('Current recap (recap 0s old, stage changed since)');
    expect(output.stdout).toContain('Older recap (recap age unknown)');
    expect(output.stdout).toContain('\n  no recap');
    expect(output.stdout).toContain(
      '3 live Tickets.\nNot shown: 9 in backlog, 104 done. Add --backlog, --done, or --all.\n',
    );
    expect(output.stdout).not.toContain('Returned');
    await run(
      ['ticket', 'list', '--done', '--manager', 'si_1', '--machine-id', 'mac', '--unblocked'],
      SERVER,
    );
    expect(request.mock.lastCall?.[3]?.params).toMatchObject({
      scope: 'done',
      manager_id: 'si_1',
      machine_id: 'mac',
      unblocked: true,
    });
    expect((await run(['ticket', 'list', '--done', '--all'], SERVER)).exit_code).toBe(1);
  } finally {
    request.mockRestore();
    vi.useRealTimers();
  }
});

test('CLI validates missing native values and skips an absent optional page continuation', async () => {
  const request = vi.spyOn(http, 'send').mockResolvedValue({});
  try {
    expect(
      (await run(['project', 'set', 'project_orchid', 'colour', '--value', '6'], SERVER)).exit_code,
    ).toBe(2);
    expect(request).not.toHaveBeenCalled();
    const missing = await run(
      ['project', 'create', '--name', 'Missing wire values', '--json'],
      SERVER,
    );
    expect(missing).toMatchObject({ exit_code: 1, stdout: '' });
    expect(JSON.parse(missing.stderr).error).toMatchObject({
      code: 'validation',
      message: expect.stringMatching(/required/),
    });
    request.mockResolvedValue({
      datasets: [],
      page: { return_count: 0, match_count: 0, omitted_before: 0, omitted_after: 0 },
    });
    const paged = await run(['dataset', 'list'], SERVER);
    expect(paged).toMatchObject({ exit_code: 0, stderr: '' });
    expect(paged.stdout).toContain('Returned 0 of 0 matches.');
    expect(paged.stdout).not.toMatch(/Use --limit|undefined|\[object Object\]/);
    // Python dict.get never returns inherited values or approval functions.
    const names = ['__proto__', 'constructor', 'toString'];
    request.mockResolvedValue({
      id: 't_own_keys',
      recap: '',
      needs: 'ready',
      workflow: { fields: names.map((id) => ({ id })) },
      field_values: {},
      field_approvals: {},
    });
    const record = await run(['ticket', 'show', 't_own_keys'], SERVER);
    expect(record).toMatchObject({ exit_code: 0, stderr: '' });
    for (const name of names) expect(record.stdout).toContain(`  ${name}:\n    character_count: 0`);
    request.mockResolvedValue({
      id: 't_held',
      title: 'Held step',
      recap: 'Awaiting work',
      machine_id: 'mac',
      blocked: true,
      ticket_status: 'agent_owned',
      agent_state: 'idle',
      stage: 'needs_implementation',
      needs: 'blocked',
      awaiting_answer: true,
      blocker_summary: {
        blocked_by: [{ title: 'Dependency', ticket_id: 't_dependency', stage: 'plan' }],
      },
      workflow: { fields: [] },
      field_values: {},
    });
    const held = await run(['ticket', 'show', 't_held', 'recap'], SERVER);
    expect(held.stdout).toContain(
      `  ticket_status: ${AGENT_STATUS_WORDS.worker_owned}\n  worker: idle\n  stage: needs_implementation`,
    );
    expect(held.stdout).toContain('  awaiting_answer: true');
    expect(held.stdout).toContain('  blocked_by: Dependency (t_dependency, plan)');
    expect(held.stdout).toContain('  machine_id: mac\n  blocked: true');
    const wire = await run(['ticket', 'show', 't_held', '--json'], SERVER);
    expect(JSON.parse(wire.stdout).header).toMatchObject({
      awaiting_answer: true,
      needs: 'blocked',
      machine_id: 'mac',
      blocked: true,
      ticket_status: 'agent_owned',
      agent_state: 'idle',
    });
  } finally {
    request.mockRestore();
  }
});

test('machine commands print the credential once and merge ticket destination inputs', async () => {
  const remote = 'ad1f66de-bcaa-45b7-918a-8d0e7a018ae1';
  const grant = { machine_id: remote, credential: 'synthetic-secret', issued_at_ms: 100 };
  const request = vi.spyOn(http, 'send').mockResolvedValue(grant);
  try {
    request.mockResolvedValueOnce({
      backends: [
        {
          backend_key: 'claude',
          installed: true,
          available_models: [{ model_id: 'opus', display_name: 'Opus 5.6' }],
        },
      ],
    });
    expect((await run(['machine', 'models', remote], SERVER)).stdout.trim()).toBe(
      'claude  Opus 5.6  opus',
    );
    const registered = await run(['machine', 'register', 'Build host', '--json'], SERVER);
    expect(JSON.parse(registered.stdout)).toEqual(grant);
    expect(request.mock.lastCall?.slice(1)).toEqual([
      'POST',
      '/api/machines',
      { json_body: { name: 'Build host' } },
    ]);
    const human = await run(['machine', 'replace-credential', remote], SERVER);
    expect(human.stdout.split(grant.credential)).toHaveLength(2);
    expect(request.mock.lastCall?.slice(1)).toEqual(['POST', `/api/machines/${remote}/credential`]);
    const private_grant = { ...grant, credential: 'x'.repeat(43) },
      revision = 'a'.repeat(40);
    request.mockResolvedValueOnce({ app_sha: revision }).mockResolvedValueOnce(private_grant);
    const joined = await run(
      ['machine', 'join-command', 'Build host', '--home', 'https://home.example'],
      SERVER,
    );
    expect(joined.exit_code).toBe(0);
    expect(request.mock.calls.slice(-2).map((call) => call.slice(1))).toEqual([
      ['GET', '/api/meta'],
      ['POST', '/api/machines', { json_body: { name: 'Build host' } }],
    ]);
    const command = joined.stdout
      .split('\n')
      .find((line) => line.startsWith('regular_staff_join_script='))!;
    expect(command).toContain(remote);
    expect(command).toContain(revision);
    expect(command).not.toContain(private_grant.credential);
    expect(joined.stdout.split(private_grant.credential)).toHaveLength(2);
    request.mockClear();
    const invalid_home = await run(
      ['machine', 'join-command', 'Build host', '--home', 'http://home.example'],
      SERVER,
    );
    expect(invalid_home.exit_code).toBe(1);
    expect(request).not.toHaveBeenCalled();

    request.mockResolvedValue({
      id: 't_created',
      stage: 'needs_brief',
      supervision_receipt: 'Owner review',
    });
    const machine = { machine_id: remote, name: 'Mac 1', available: true };
    const list = async (destination: object | null) => {
      request.mockResolvedValueOnce({ machines: [machine] }).mockResolvedValueOnce({ destination });
      return (await run(['machine', 'list'], SERVER)).stdout;
    };
    const cloud = { machine_id: 'cloud', name: 'Cloud', ready: false };
    expect(await list(null)).toBe(`${remote} Mac 1 Available\n`);
    expect(await list(cloud)).toContain('\ncloud Cloud Needs a setup by a person\n');
    expect(await list({ ...cloud, ready: true })).toContain('\ncloud Cloud Ready\n');

    const args = ['ticket', 'create', '--machine-id', remote];
    const created = await run(args, SERVER, async () => Buffer.from('{"title":"Remote"}'));
    expect(created.exit_code).toBe(0);
    expect(request.mock.lastCall?.slice(1)).toEqual([
      'POST',
      '/api/tickets',
      { json_body: { title: 'Remote', machine_id: remote } },
    ]);
    request.mockClear();
    const duplicate = await run(args, SERVER, async () =>
      Buffer.from(JSON.stringify({ machine_id: remote })),
    );
    expect(duplicate.exit_code).toBe(1);
    expect(duplicate.stderr).toContain('machine_id accepts one input source');
    expect(request).not.toHaveBeenCalled();
  } finally {
    request.mockRestore();
  }
});

// Risk: the shared text rule reads the wrong source, or reads stdin when a flag was given.
test('message input takes one source and rejects invalid sends and previews locally', async () => {
  const request = vi.spyOn(http, 'send').mockResolvedValue({ fate: 'delivered' });
  const stdin = vi.fn(async () => Buffer.from('From stdin.\r\n'));
  const file = join(mkdtempSync(join(tmpdir(), 'panels-cli-')), 'message.md');
  writeFileSync(file, 'From a file.');
  const message = () => (request.mock.lastCall?.[3]?.json_body as { message?: string })?.message;
  try {
    expect(
      (await run(['send-message', '--owner', '--message', 'Inline.'], SERVER, stdin)).exit_code,
    ).toBe(0);
    expect(message()).toBe('Inline.');
    expect(stdin).not.toHaveBeenCalled();
    await run(['send-message', '--owner', '--body-file', file], SERVER, stdin);
    expect(message()).toBe('From a file.');
    await run(['send-message', '--owner'], SERVER, stdin);
    expect(message()).toBe('From stdin.\n');
    await run(['send-message', '--owner', '--urgent', '--message', 'Now.'], SERVER, stdin);
    expect(request.mock.lastCall?.[3]).toMatchObject({ json_body: { urgent: true } });
    request.mockClear();
    const both = await run(
      ['send-message', '--owner', '--message', 'one', '--body-file', file],
      SERVER,
      stdin,
    );
    expect(both.exit_code).toBe(1);
    expect(both.stderr).toContain('one way only');
    const urgent_to_agent = await run(
      ['send-message', '--chief', '--urgent', '--message', 'Now.'],
      SERVER,
      stdin,
    );
    expect(urgent_to_agent.stderr).toContain('--urgent works only with --owner');
    const empty = await run(['send-message', '--owner'], SERVER, async () => Buffer.from(' \n'));
    expect(empty.exit_code).toBe(1);

    const preview = (args: string[], source: string) =>
      run(['message', 'preview', '-', ...args], SERVER, async () => Buffer.from(source));
    const bad = await preview(['--inline'], 'No live HTML here.');
    expect(bad.exit_code).not.toBe(0);
    expect(bad.stderr).toContain('one inline page');
    const invalid = await preview(
      ['--fill', 'City', '--press', 'Review'],
      '<form data-answers></form>',
    );
    expect(invalid.stderr).toContain('NAME=VALUE');
    expect(request).not.toHaveBeenCalled();
  } finally {
    request.mockRestore();
  }
});

// Risk: the CLI loses the ID that names an accepted message, or misprints an older home's answer.
test('send-message names its message and prints acceptance and older answers', async () => {
  const request = vi.spyOn(http, 'send');
  const sent = async (answer: Record<string, unknown>, extra: string[] = []) => {
    request.mockResolvedValueOnce(answer);
    const output = await run(['send-message', '--chief', '--message', 'Hi', ...extra], SERVER);
    const options = request.mock.lastCall?.[3] as {
      json_body: { message_id: string };
      request_id: string;
    };
    expect(options.request_id).toBe(options.json_body.message_id);
    return { ...output, id: options.json_body.message_id };
  };
  try {
    const accepted = await sent({ fate: 'accepted', message_id: 'echo' });
    expect(accepted.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(accepted).toMatchObject({
      exit_code: 0,
      stdout: `accepted for delivery · ${accepted.id}\n`,
    });
    const recorded = await sent({ fate: 'recorded' });
    expect(recorded.stdout).toBe(`recorded · ${recorded.id}\n`);
    expect(recorded.id).not.toBe(accepted.id);
    expect((await sent({ fate: 'refused', refusal_reason: 'no_such_conversation' })).stdout).toBe(
      'message refused: no_such_conversation\n',
    );
    expect((await sent({ fate: 'started' })).stdout).toBe('message started\n');
    const json = await sent({ fate: 'queued', queue_position: 2 }, ['--json']);
    expect(JSON.parse(json.stdout)).toEqual({
      fate: 'queued',
      queue_position: 2,
      message_id: json.id,
    });
  } finally {
    request.mockRestore();
  }
});

// Risk: The Boss has no command for a setting of the memory, or a command sends
// a choice that nobody passed.
async function memory_commands_send_only_what_changes() {
  const page = {
    choices: { enabled: true },
    activity: 'on',
    problem: null,
    agents: [],
    accounts: ['claude', 'codex'].map((program) => ({
      program,
      account_id: program,
      name: 'Personal',
    })),
  };
  const request = vi.spyOn(http, 'send').mockResolvedValue(page);
  const memory = async (args: string) => {
    const output = await run(['memory', ...args.split(' ')], SERVER);
    expect(output, args).toMatchObject({ exit_code: 0, stderr: '' });
    const [, method, path, options] = request.mock.lastCall!;
    return [method, path.replace('/api/', ''), options?.json_body];
  };
  try {
    expect(await memory('on')).toEqual(['PUT', 'memory', { enabled: true }]);
    expect(await memory('off')).toEqual(['PUT', 'memory', { enabled: false }]);
    expect(await memory('choices')).toEqual(['GET', 'memory', undefined]);
    expect(await memory('choices --suggest-claims false')).toEqual([
      'PUT',
      'memory',
      { suggests_claims: false },
    ]);
    const every_choice = {
      '--notes-model claude': {
        notes_model: { backend_key: 'claude', account_id: 'claude', model_id: null },
      },
      '--memory-model codex/a/b': {
        memory_model: { backend_key: 'codex', account_id: 'codex', model_id: 'a/b' },
      },
      '--writing-model claude/c': {
        deep_model: { backend_key: 'claude', account_id: 'claude', model_id: 'c' },
      },
      '--helpers-model codex': {
        subagent_model: { backend_key: 'codex', account_id: 'codex', model_id: null },
      },
      '--only-my-taste true': { only_my_taste: true },
      '--save-during-chats true': { saves_during_chat: true },
      '--pages-at-start false': { brings_at_start: false },
      '--pages-with-messages false': { brings_with_messages: false },
      '--suggest-claims false': { suggests_claims: false },
      '--memory-skills false': { publish_skills: false },
      '--setup-advice false': { publish_advisor: false },
      '--days-between-nights 7': { days_between_nights: 7 },
      '--time-zone Europe/Paris': { time_zone: 'Europe/Paris' },
      '--remove-search-key': { search_key: null },
    };
    const [method, path, sent] = await memory(`choices ${Object.keys(every_choice).join(' ')}`);
    expect([method, path]).toEqual(['PUT', 'memory']);
    expect(sent).toEqual(Object.assign({}, ...Object.values(every_choice)));
    // The page in Settings saves only these fields. `on` and `off` have one, and one is the place in the setup.
    expect(['enabled', 'setup_step', ...Object.keys(sent as object)].sort()).toEqual(
      Object.keys(CHOICES_SCHEMA.properties).sort(),
    );
    const accounts = [
      { account_id: 'claude', program: 'claude', name: 'Personal', is_default: true, models: [] },
      { account_id: 'acc_work', program: 'claude', name: 'Work', is_default: false, models: [] },
    ];
    const notes_model = { backend_key: 'claude', account_id: 'acc_work', model_id: 'c' };
    const memory_model = { ...notes_model, account_id: null };
    request.mockResolvedValue({
      ...page,
      choices: { notes_model, memory_model },
      agents: [{ backend_key: 'claude', label: 'Claude', models: [], accounts }],
      accounts,
      machines: [{ machine_id: 'home', is_home: true }],
      backends: [],
    });
    const named = await run('memory choices --notes-model claude@Work/c'.split(' '), SERVER);
    expect(request.mock.lastCall![3]).toEqual({ json_body: { notes_model } });
    expect(named.stdout).toContain('notes_model: claude@Work/c\n');
    expect(named.stdout).toContain('memory_model: claude/c (the default account, now Personal)');
    request.mockResolvedValue(page);
    for (const [args, method, path] of [
      ['try-again', 'POST', 'memory/try-again'],
      ['try-again --only-lessons', 'POST', 'memory/learning/try-again'],
    ] as const)
      expect(await memory(args)).toEqual([method, path, undefined]);
    // The shared path for writes keeps a copy, so the key goes alone on the path of the services.
    request.mockClear();
    const key = 'invented-search-key';
    const saved = await run(
      'memory choices --search-service voyage --search-key-file - --suggest-claims true'.split(' '),
      SERVER,
      async () => Buffer.from(key + '\n'),
    );
    expect(saved.stdout).not.toContain(key);
    expect(request.mock.calls.map(([, ...sent]) => sent)).toEqual([
      ['POST', '/api/memory/search-key', { json_body: { service: 'voyage', key } }],
      ['PUT', '/api/memory', { json_body: { suggests_claims: true } }],
    ]);
    request.mockReset();
    const result = {
      pages: 1,
      unchanged: 0,
      secrets: 0,
      unreadable: [0],
      slug: 'voice-notes/blue',
    };
    let asked = 0;
    request.mockImplementation(async (_inv, method, path) => {
      if (method === 'POST') return { work: 'w' };
      if (path.endsWith('/w')) return ++asked === 1 ? { running: true } : { result };
      return { chat_exports: { mapping: { format: 'chatgpt' } } };
    });
    const chats = ['Kites', 'Lanterns'].map((title) => ({ title, mapping: {} }));
    const checked = await run(['memory', 'chats', '-', '--chat', '2'], SERVER, async () =>
      Buffer.from(JSON.stringify(chats)),
    );
    expect(checked.stdout).toContain('2: Lanterns (not readable)');
    expect(checked.stdout).not.toContain('Kites');
    const noted = await run(['memory', 'voice', '--message', 'Blue.'], SERVER);
    expect(noted.stdout).toBe('Saved in voice-notes/blue.\n');
    expect(request.mock.calls.map(([, method, path]) => [method, path])).toEqual([
      ['GET', '/api/memory'],
      ['POST', '/api/memory/parts'],
      ['GET', '/api/memory/parts/w'],
      ['GET', '/api/memory/parts/w'],
      ['POST', '/api/memory/parts'],
      ['GET', '/api/memory/parts/w'],
    ]);
  } finally {
    request.mockRestore();
  }
}

// Risk: recap writes another record, or writes the owner's when no identity is present.
test('recap writes the caller record for each role and refuses without an identity, and memory commands send only what changes', async () => {
  await memory_commands_send_only_what_changes();
  const request = vi.spyOn(http, 'send').mockResolvedValue({});
  const stdin = async () => Buffer.from('Done.');
  try {
    const roles: [NodeJS.ProcessEnv, string, string][] = [
      [
        { REGULAR_STAFF_ACTOR: 'worker', REGULAR_STAFF_TICKET_ID: 't_me' },
        'PATCH',
        '/api/tickets/t_me',
      ],
      [
        { REGULAR_STAFF_ACTOR: 'manager', REGULAR_STAFF_MANAGER_ID: 'si_me' },
        'PATCH',
        '/api/managers/si_me',
      ],
      [{ REGULAR_STAFF_ACTOR: 'chief' }, 'PATCH', '/api/managers/chief'],
    ];
    for (const [identity, method, path] of roles) {
      const result = await run(['recap'], { ...SERVER, ...identity }, stdin);
      expect(result).toMatchObject({ exit_code: 0, stdout: 'recap written\n' });
      expect(request.mock.lastCall?.slice(1)).toEqual([
        method,
        path,
        { json_body: { recap: 'Done.' } },
      ]);
    }
    request.mockClear();
    const nobody = await run(['recap'], SERVER, stdin);
    expect(nobody.exit_code).toBe(1);
    expect(nobody.stderr).toContain('No staff call writes a recap without an agent identity.');
    expect(request).not.toHaveBeenCalled();
  } finally {
    request.mockRestore();
  }
});

// A separate title edit would survive a refused Brief approval.
// An approval that names no Reviewer must leave the choice to the server.
const APPLIED = { receipt_contract: 1, receipt: { outcome: 'applied', error: null } };
test('ticket show and approve respect the review assignment, and send-back sends its guidance', async () => {
  const request = vi.spyOn(http, 'send');
  const assigned = { kind: 'manager', id: 'si_me' };
  const chief = { ...SERVER, REGULAR_STAFF_ACTOR: 'chief' };
  const question = 'Do the columns match?';
  const detail = (field: string) => ({
    id: 't_cli',
    recap: '',
    needs: 'agent_approval',
    stage: 'needs_' + field,
    manager: assigned,
    manager_id: assigned.id,
    ceiling_holder: assigned,
    pending_proposal: { field, proposal_id: 2 },
    review_note: 'Is the total right?',
    workflow: {
      fields: [],
      stages: [
        { id: 'needs_brief', gating_field: 'brief', review_questions: ['Other stage?'] },
        { id: 'needs_what_changes', gating_field: 'what_changes' },
        {
          id: 'needs_implementation',
          gating_field: 'implementation',
          instructions: 'Export the report.',
          review_questions: [question],
        },
        { id: 'needs_consequences', gating_field: 'consequences' },
        { id: 'done', is_terminal: true },
      ],
      advance: { needs_consequences: 'done' },
    },
  });
  const manager = { ...SERVER, REGULAR_STAFF_ACTOR: 'manager', REGULAR_STAFF_MANAGER_ID: 'si_me' };
  try {
    const blank = await run(
      ['ticket', 'approve', 't_cli', '--ceiling', 'needs_consequences', '--note', ''],
      chief,
    );
    expect(blank.exit_code).toBe(1);
    expect(blank.stderr).toContain('--note');
    expect(request).not.toHaveBeenCalled();
    request.mockResolvedValueOnce(detail('implementation'));
    const refused = await run(
      ['ticket', 'approve', 't_cli', '--ceiling', 'needs_consequences', '--holder', 'me'],
      manager,
    );
    expect(refused.exit_code).toBe(1);
    expect(refused.stderr).toContain('Use --holder owner, --holder chief, or --holder MANAGER_ID');
    request
      .mockResolvedValueOnce(detail('implementation'))
      .mockResolvedValueOnce(APPLIED)
      .mockResolvedValueOnce({ id: 't_cli' });
    const approved = await run(
      [
        'ticket',
        'approve',
        't_cli',
        '--ceiling',
        'needs_consequences',
        '--note',
        'Check the merge.\nKeep the branch.',
      ],
      chief,
    );
    expect(approved).toMatchObject({ exit_code: 0, stdout: 't_cli approved implementation\n' });
    const post = () => request.mock.calls.findLast((call) => call[1] === 'POST')!;
    expect(post()[3]?.json_body).toEqual({
      decision: 'approve',
      field: 'implementation',
      proposal_id: 2,
      next_ceiling: 'needs_consequences',
      message: 'Check the merge.\nKeep the branch.',
    });
    const onward = [
      'ticket',
      'approve',
      't_cli',
      '--ceiling',
      'needs_implementation',
      '--kickoff-title',
      'New title',
    ];
    request
      .mockResolvedValueOnce(detail('brief'))
      .mockResolvedValueOnce(APPLIED)
      .mockResolvedValueOnce({ id: 't_cli' });
    expect((await run(['ticket', 'approve', 't_cli', '--ceiling', 'done'], chief)).exit_code).toBe(
      0,
    );
    expect(post()[3]?.json_body).toMatchObject({ next_ceiling: 'done' });
    // Without --holder, the server picks the Reviewer. The caller never replaces it.
    for (const [holder, sent] of [
      [[], {}],
      [['--holder', 'si_me'], { next_holder: assigned }],
    ] as const) {
      request
        .mockResolvedValueOnce(detail('brief'))
        .mockResolvedValueOnce(APPLIED)
        .mockResolvedValueOnce({ id: 't_cli' });
      expect((await run([...onward, ...holder], manager)).exit_code).toBe(0);
      expect(post()[3]?.json_body).toEqual({
        decision: 'approve',
        field: 'brief',
        proposal_id: 2,
        kickoff_title: 'New title',
        next_ceiling: 'needs_implementation',
        ...sent,
      });
    }
    expect(request.mock.calls.some((call) => call[1] === 'PATCH')).toBe(false);
    request
      .mockResolvedValueOnce(detail('consequences'))
      .mockResolvedValueOnce(APPLIED)
      .mockResolvedValueOnce({ id: 't_cli' });
    expect((await run(['ticket', 'approve', 't_cli'], SERVER)).exit_code).toBe(0);
    const approval = post();
    expect(approval[2]).toMatch(
      /^\/api\/tickets\/t_cli\/decision-operations\/cli%3A[0-9a-f-]{36}$/,
    );
    expect(approval[3]).toEqual({
      json_body: { decision: 'approve', field: 'consequences', proposal_id: 2 },
    });
    request
      .mockResolvedValueOnce(detail('consequences'))
      .mockResolvedValueOnce(APPLIED)
      .mockResolvedValueOnce({ id: 't_cli' });
    const sent_back = await run(
      ['ticket', 'send-back', 't_cli', '--proposal-id', '2'],
      SERVER,
      async () => Buffer.from('Exact stdin guidance.'),
    );
    expect(sent_back).toMatchObject({ exit_code: 0, stdout: 't_cli proposal sent back\n' });
    // Each run is its own operation, so a refused decision can be corrected and sent again.
    expect(post()[2]).not.toBe(approval[2]);
    expect(post()[3]).toEqual({
      json_body: {
        decision: 'send_back',
        field: 'consequences',
        proposal_id: 2,
        message: 'Exact stdin guidance.',
      },
    });

    // The supervisor's own note reaches no agent. A CLI that can name a note always says so.
    request
      .mockResolvedValueOnce(detail('consequences'))
      .mockResolvedValueOnce(APPLIED)
      .mockResolvedValueOnce({ id: 't_cli' });
    expect((await run(['ticket', 'approve', 't_cli', '--note', 'Good.'], manager)).stdout).toBe(
      't_cli approved consequences. The Ticket is Done. No agent receives your note. It stays in the Ticket: staff ticket show t_cli --decision\n',
    );
    const own = { ...SERVER, REGULAR_STAFF_ACTOR: 'worker', REGULAR_STAFF_TICKET_ID: 't_cli' };
    for (const [args, read_note] of [
      [[], null],
      [['--read-note', '2'], 2],
    ] as const) {
      request.mockResolvedValueOnce({ id: 't_cli', filed_stage: 'needs_brief' });
      const filed = await run(['ticket', 'propose', '--message', 'Done.', ...args], own);
      expect(filed.exit_code, filed.stderr).toBe(0);
      expect(post()[3]?.json_body).toEqual({ body: 'Done.', read_note });
    }
    // A card holds the files of its own Worker, and none from the folder of another agent.
    const folder = join(mkdtempSync(join(tmpdir(), 'cards-')), 'data/files/tickets');
    for (const id of ['t_cli', 't_other']) {
      mkdirSync(join(folder, id), { recursive: true });
      writeFileSync(join(folder, id, 'a.png'), id);
      writeFileSync(join(folder, id, 'card.html'), '<img src="a.png"><img src="../t_other/a.png">');
    }
    const propose_card = (id: string, html: string) => {
      const file = join(folder, id, 'card.json');
      writeFileSync(file, JSON.stringify({ design: { html } }));
      request.mockResolvedValueOnce({ id: 't_cli', filed_stage: 'needs_brief' });
      return run(['ticket', 'propose', '--message', 'Done.', '--card', file], own);
    };
    const sent = `data:image/png;base64,${Buffer.from('t_cli').toString('base64')}`;
    for (const [html, design] of [
      ['@card.html', `<img src="${sent}"><img src="../t_other/a.png">`],
      ['@../t_other/card.html', '@../t_other/card.html'],
    ] as const) {
      expect((await propose_card('t_cli', html)).stderr).toBe('');
      expect(post()[3]?.json_body).toMatchObject({ card: { design: { html: design } } });
    }
    const before = request.mock.calls.length;
    expect((await propose_card('t_other', '@card.html')).stderr).toContain('another agent');
    expect(request.mock.calls).toHaveLength(before);
    request.mockReset();
    // A proposal that waits names its Reviewer from the same answer.
    for (const [ceiling_holder, reviewer] of [
      [{ kind: 'owner', id: 'owner' }, 'the User'],
      [{ kind: 'chief', id: 'chief' }, 'The Boss'],
      [{ kind: 'manager', id: 'm_ops' }, 'Operations'],
      [{ kind: 'agent', id: 'claude/claude-opus-5-6/high' }, 'Opus 5.6'],
    ] as const) {
      request.mockResolvedValueOnce({
        id: 't_cli',
        filed_stage: 'needs_what_changes',
        stage: 'needs_what_changes',
        workflow: { stages: [{ id: 'needs_what_changes', label: 'What Changes' }] },
        manager_title: 'Operations',
        ceiling_holder,
        pending_proposal: { body: 'Done.' },
      });
      expect((await run(['ticket', 'propose', '--message', 'Done.'], own)).stdout).toBe(
        `Your What Changes went to ${reviewer} for review. They have been notified.\n`,
      );
    }
    const old_option = await run(['ticket', 'show', '--send-back'], own);
    expect(old_option).toMatchObject({
      exit_code: 2,
      stderr: expect.stringContaining('--decision'),
    });

    const pending: Record<string, unknown> = detail('implementation');
    request.mockResolvedValue(pending);
    for (const [decision, line] of [
      [null, 'none yet'],
      [
        { decision: 'accepted_automatically', field_label: 'Brief', proposal_id: null },
        'Regular Staff accepted the Brief without a review.',
      ],
      [
        {
          decision: 'send_back',
          actor_label: 'The Boss',
          field_label: 'Brief',
          proposal_id: 4,
          delivery: 'read',
        },
        'The Boss sent back the Brief proposal #4, with a note. Read it: staff ticket show t_cli --decision',
      ],
    ] as const) {
      pending.decision = decision;
      expect((await run(['ticket', 'show', 't_cli'], manager)).stdout).toContain(
        `\n  decision: ${line}\n`,
      );
    }
    const show = ['ticket', 'show'];
    const summary = await run([...show, 't_cli'], manager);
    expect(summary.exit_code, summary.stderr).toBe(0);
    expect(summary.stdout).toMatch(
      /\n\nReview questions\n1. Do the columns match\?\n2. Is the total right\? \(from the User\)\n$/,
    );
    const result = await run([...show, 't_cli', 'proposal', '--json'], manager);
    const projection = JSON.parse(result.stdout);
    expect(projection.review_questions).toEqual([question, 'Is the total right? (from the User)']);
    expect(projection.parts.proposal.value).toEqual(pending.pending_proposal);
    expect((await run([...show, 't_cli'], chief)).stdout).not.toContain(question);
    const ownWorker = {
      ...SERVER,
      REGULAR_STAFF_ACTOR: 'worker',
      REGULAR_STAFF_TICKET_ID: 't_cli',
    };
    for (const args of [['workflow'], ['t_cli', 'workflow', 'proposal', '--json']]) {
      const own = (await run([...show, ...args], ownWorker)).stdout;
      expect(own).toContain('Export the report.');
      expect(own).not.toMatch(
        /review_questions|Review questions|Do the columns|Other stage|review_note|Is the total/,
      );
    }
  } finally {
    request.mockRestore();
  }
});

// Risk: manager show names the wrong page commands, or reads the caller's own Manager when an id
// is given.
test('manager show defaults to the caller and names its page commands', async () => {
  const request = vi.spyOn(http, 'send').mockResolvedValue({
    id: 'si_me',
    title: 'Mine',
    settled: false,
    recap: 'Recap',
    ticket_needs: { owner_approval: 1, working: 2, done: 4 },
  });
  try {
    const own = await run(['manager', 'show', 'recap'], {
      ...SERVER,
      REGULAR_STAFF_ACTOR: 'manager',
      REGULAR_STAFF_MANAGER_ID: 'si_me',
    });
    expect(request.mock.lastCall?.[3]).toEqual({ params: { detail: 'full', id: 'si_me' } });
    expect(own.stdout).toContain('  page_edit: staff page edit --manager si_me\n');
    expect(own.stdout).toContain(
      `  tickets: 1 Needs User review, 2 ${AGENT_STATUS_WORDS.worker_owned}; 4 done\n`,
    );
    expect(own.stdout).toContain('parts:\n  recap:\n    value: Recap');
    const page = await run(['manager', 'show', 'si_me', 'page'], SERVER);
    expect(page.stderr).toContain('Use: staff page show --manager MANAGER_ID');
  } finally {
    request.mockRestore();
  }
});

// Risk: during an install this CLI reaches the release before it, so a list silently includes
// backlog with no need column.
test('each new read refuses an old-server response instead of printing it', async () => {
  const old_page = complete_page(1);
  const cases: [string[], unknown][] = [
    [
      ['ticket', 'list'],
      { tickets: [{ id: 't_old', stage: 'done', title: 'Old' }], page: old_page },
    ],
    [['ticket', 'show', 't_old'], { id: 't_old', workflow: { fields: [] }, field_values: {} }],
    [['manager', 'list'], { managers: [{ id: 'si_old', title: 'Old' }], page: old_page }],
    [['manager', 'show', 'si_old'], { id: 'si_old', title: 'Old', recap: '' }],
    [['review'], { available: true, total: 0, cards: [] }],
  ];
  const request = vi.spyOn(http, 'send');
  try {
    for (const [argv, body] of cases) {
      request.mockResolvedValue(body);
      const human = await run(argv, SERVER);
      expect(human, argv.join(' ')).toEqual({
        exit_code: 1,
        stdout: '',
        stderr:
          'error: The Regular Staff server is older than this command. It is being updated. Run the command again in a few minutes.\n',
      });
      const machine = await run([...argv, '--json'], SERVER);
      expect(machine.stdout).toBe('');
      expect(JSON.parse(machine.stderr).error.code).toBe('server_too_old');
    }
  } finally {
    request.mockRestore();
  }
});

// Ambiguous selectors must not turn an individual move into a bulk move.
test('machine move-work sends an explicit owner and reports partial failures', async () => {
  const result = {
    owner: { kind: 'chief' },
    title: 'Chief',
    machine_id: 'second',
    moved: true,
    error: 'The new conversation did not start.',
  };
  const path = '/api/work-moves/operations';
  const request = vi.spyOn(http, 'send');
  const environment = {
    REGULAR_STAFF_SERVER_URL: 'http://127.0.0.1:19020',
    REGULAR_STAFF_ACTOR: '',
  };
  try {
    const ambiguous = await run(
      ['machine', 'move-work', 'second', '--chief', '--everything'],
      environment,
    );
    expect(ambiguous.exit_code).not.toBe(0);
    expect(request).not.toHaveBeenCalled();
    const operation_id = 'move-one';
    const feed = { operations: [{ operation_id, items: [{ owner: result.owner, result }] }] };
    request.mockResolvedValueOnce({ operation_id }).mockResolvedValueOnce(feed);
    const progress = vi.fn(async (_text: string) => {});
    const args = ['machine', 'move-work', 'second', '--chief', '--json'];
    const individual = await run(args, environment, undefined, progress);
    expect(progress).toHaveBeenCalledWith(
      expect.stringContaining('staff machine follow-move move-one'),
    );
    expect(request).toHaveBeenNthCalledWith(1, expect.anything(), 'POST', path, {
      json_body: { owner: result.owner, machine_id: 'second' },
    });
    expect(request).toHaveBeenLastCalledWith(expect.anything(), 'GET', path, {
      params: { operation_id },
    });
    expect(individual.exit_code).toBe(1);
    expect(JSON.parse(individual.stdout)).toEqual(result);
    const { CliFailure } = await import('./errors.ts');
    request
      .mockRejectedValueOnce(
        new CliFailure(
          { exit_code: 1, stdout: '', stderr: 'busy' },
          { refusal: { code: 'validation', detail: { operation_id } } },
        ),
      )
      .mockResolvedValueOnce(feed);
    expect(await run(args, environment)).toEqual(individual);
    const interrupted = 'The server stopped before the move finished.';
    request
      .mockRejectedValueOnce(new CliFailure({ exit_code: 2, stdout: '', stderr: 'unavailable' }))
      .mockResolvedValueOnce({
        operations: [{ items: [{ result: { ...result, moved: false, error: interrupted } }] }],
      });
    const later = await run(['machine', 'follow-move', operation_id], environment);
    expect(later).toMatchObject({ exit_code: 1, stdout: 'Chief: ' + interrupted + '\n' });
    request.mockResolvedValueOnce({ operation_id }).mockResolvedValueOnce({
      operations: [
        {
          everything: true,
          items: [{ result: { ...result, moved: false, error: 'Push work first.' } }],
        },
      ],
    });
    const batch = await run(['machine', 'move-work', 'second', '--everything'], environment);
    expect(request).toHaveBeenCalledWith(expect.anything(), 'POST', path, {
      json_body: { machine_id: 'second' },
    });
    expect(batch).toMatchObject({ exit_code: 1, stdout: 'Chief: Push work first.\n' });
    // Machine removal groups multiple items without setting the everything flag.
    const results = [
      { ...result, owner: { kind: 'ticket', id: 't_1' }, title: 'Guide', error: null },
      result,
    ];
    request.mockResolvedValueOnce({
      operations: [{ everything: false, items: results.map((result) => ({ result })) }],
    });
    const removal = await run(['machine', 'follow-move', operation_id, '--json'], environment);
    expect(removal.exit_code).toBe(1);
    expect(JSON.parse(removal.stdout)).toEqual({ results });
  } finally {
    request.mockRestore();
  }
});

// Risk: a reset command posts to the wrong conversation, or to a live one other than its target.
test('manager reset, chief reset and manager order post to their own routes', async () => {
  const request = vi.spyOn(http, 'send').mockResolvedValue({ conversation_id: null });
  try {
    const manager = await run(['manager', 'reset', 'si_x'], SERVER);
    expect(manager).toMatchObject({ exit_code: 0, stdout: 'si_x has a fresh session\n' });
    expect(request.mock.lastCall?.slice(1)).toEqual([
      'POST',
      '/api/managers/si_x/conversation/reset',
    ]);
    const chief = await run(['chief', 'reset'], SERVER);
    expect(chief).toMatchObject({ exit_code: 0, stdout: 'The Boss has a fresh session\n' });
    expect(request.mock.lastCall?.slice(1)).toEqual([
      'POST',
      '/api/managers/chief/conversation/reset',
    ]);
    request.mockResolvedValue({
      managers: [
        { id: 'si_b', title: 'Second', settled: false },
        { id: 'si_a', title: 'First', settled: true },
      ],
    });
    for (const direction of ['before', 'after']) {
      const output = await run(['manager', 'order', 'si_b', `--${direction}`, 'si_a'], SERVER);
      expect(output).toMatchObject({ exit_code: 0, stdout: 'si_b Second\nsi_a First (settled)\n' });
      expect(request.mock.lastCall?.slice(1)).toEqual([
        'PATCH',
        '/api/managers/si_b/order',
        { json_body: { [direction]: 'si_a' } },
      ]);
    }
    request.mockClear();
    for (const flags of [[], ['--before', 'si_a', '--after', 'si_c']]) {
      const output = await run(['manager', 'order', 'si_b', ...flags], SERVER);
      expect(output.exit_code).not.toBe(0);
      expect(output.stderr).toContain('Choose exactly one');
    }
    expect(request).not.toHaveBeenCalled();
  } finally {
    request.mockRestore();
  }
});

test('manager create and configure send complete launch choices and reject partial choices', async () => {
  const request = vi.spyOn(http, 'send').mockResolvedValue({
    id: 'si_created',
    startup: null,
    accounts: [{ program: 'codex', account_id: 'codex', name: 'Personal' }],
  });
  try {
    const created = await run(
      [
        'manager',
        'create',
        '--title',
        'Selected model',
        '--project-id',
        'project_vylo',
        '--backend',
        'codex',
        '--model',
        'sample-secondary',
        '--reasoning-effort',
        'high',
      ],
      { ...SERVER, REGULAR_STAFF_ACTOR: 'chief' },
    );
    expect(created).toMatchObject({ exit_code: 0 });
    expect(request.mock.lastCall?.slice(1)).toEqual([
      'POST',
      '/api/managers',
      {
        json_body: {
          title: 'Selected model',
          project_id: 'project_vylo',
          frame: '',
          employee_backend: 'codex',
          employee_account_id: 'codex',
          employee_launch_model: 'sample-secondary',
          employee_launch_reasoning_effort: 'high',
        },
      },
    ]);

    const configured = await run(
      [
        'manager',
        'configure',
        'si_existing',
        '--backend',
        'codex',
        '--model',
        'sample-secondary',
        '--reasoning-effort',
        'high',
      ],
      { ...SERVER, REGULAR_STAFF_ACTOR: 'chief' },
    );
    expect(configured).toMatchObject({ exit_code: 0 });
    expect(request.mock.lastCall?.slice(1)).toEqual([
      'PUT',
      '/api/managers/si_existing/launch-defaults',
      {
        json_body: {
          employee_backend: 'codex',
          employee_account_id: 'codex',
          employee_launch_model: 'sample-secondary',
          employee_launch_reasoning_effort: 'high',
        },
      },
    ]);

    request.mockClear();
    for (const args of [
      [
        'manager',
        'create',
        '--title',
        'Partial',
        '--project-id',
        'project_vylo',
        '--model',
        'sample-secondary',
      ],
      [
        'manager',
        'create',
        '--title',
        'Partial',
        '--project-id',
        'project_vylo',
        '--reasoning-effort',
        'high',
      ],
      ['manager', 'configure', 'si_existing', '--backend', 'codex'],
    ]) {
      expect((await run(args, { ...SERVER, REGULAR_STAFF_ACTOR: 'chief' })).exit_code).toBe(1);
    }
    expect(request).not.toHaveBeenCalled();
  } finally {
    request.mockRestore();
  }
});

// Risk: work runs on another account than the one that a Manager named, and nobody hears of it.
test('a named account becomes its ID, and a wrong or signed-out one is refused before any write', async () => {
  const program = (backend_key: string, ...signed_out: string[]) => ({
    backend_key,
    accounts: ['claude', 'acc_work', 'acc_team', 'acc_old'].map((account_id) => ({
      account_id,
      readiness: { login: { state: signed_out.includes(account_id) ? 'signed_out' : 'signed_in' } },
    })),
  });
  const choice = {
    employee_backend: 'claude',
    employee_launch_model: 'sample-primary',
    employee_launch_reasoning_effort: 'high',
  };
  const account = (account_id: string, name: string) => ({ account_id, program: 'claude', name });
  const reads: Record<string, unknown> = {
    '/api/agent-accounts': {
      accounts: [
        account('claude', 'Personal'),
        account('acc_work', 'Work'),
        account('acc_team', 'Team 2'),
        // Older servers let an added account take the ID of the first one as its name.
        account('acc_old', 'Claude'),
        { account_id: 'codex', program: 'codex', name: 'Personal' },
      ],
    },
    '/api/conversation/backends': { backends: [program('claude', 'acc_team')] },
    '/api/machines': { machines: [{ machine_id: 'mac', name: 'Mac 1', is_home: true }] },
    '/api/tickets': { id: 't_1', machine_id: 'mac', ...choice },
    '/api/managers': { id: 'm_1', machine_id: 'mac' },
    '/api/managers/m_1/launch-defaults': { ...choice, employee_account_id: null },
    '/api/worker-types/coding': { profile: { default_backend: 'claude' } },
    '/api/schedules': [{ kind: 'ticket', name: 'nightly' }],
    '/api/schedules/list/charts': [],
    '/api/watches': { groups: [], reads: [] },
    '/api/schedules/nightly': { ticket: { input: { ...choice, machine_id: 'mac' } } },
  };
  const writes: unknown[] = [];
  const request = vi.spyOn(http, 'send').mockImplementation(async (_inv, method, path, options) => {
    if (method === 'GET') return reads[path];
    writes.push([method, path, options?.json_body]);
    return {
      id: 't_1',
      stage: 'needs_brief',
      supervision_receipt: '',
      employee_configuration: choice,
    };
  });
  const panels = async (args: string[], input?: unknown) => {
    writes.length = 0;
    const output = await run(args, { ...SERVER, REGULAR_STAFF_ACTOR: 'chief' }, async () =>
      Buffer.from(JSON.stringify(input ?? {})),
    );
    return { ...output, writes: [...writes] };
  };
  const agent = (id: string) => ({ kind: 'agent', id });
  try {
    const sole = await panels(['ticket', 'create'], {
      employee_backend: 'codex',
      employee_launch_model: 'sample',
      stage_reviewers: { needs_work: agent('codex/sample/high') },
    });
    expect(sole.writes).toEqual([
      [
        'POST',
        '/api/tickets',
        {
          employee_backend: 'codex',
          employee_launch_model: 'sample',
          employee_account_id: 'codex',
          stage_reviewers: { needs_work: agent('codex@codex/sample/high') },
        },
      ],
    ]);
    const saved = { ...choice, employee_account_id: 'acc_work' };
    const restarted = await panels(['ticket', 'restart-worker', 't_1', '--account', 'work']);
    expect(restarted.writes).toEqual([['POST', '/api/tickets/t_1/restart-worker', saved]]);
    for (const [named, employee_account_id] of [
      ['claude', 'acc_old'],
      ['ACC_WORK', 'acc_work'],
    ])
      expect(
        (await panels(['ticket', 'restart-worker', 't_1', '--account', named!])).writes,
      ).toEqual([['POST', '/api/tickets/t_1/restart-worker', { ...choice, employee_account_id }]]);
    const configured = await panels(['manager', 'configure', 'm_1', '--account', 'Work']);
    expect(configured.writes).toEqual([['PUT', '/api/managers/m_1/launch-defaults', saved]]);
    expect(configured.stdout).toContain('staff manager reset m_1');
    const created = await panels(['ticket', 'create'], {
      worker_type: 'coding',
      employee_account: 'Work',
      stage_reviewers: { needs_brief: null, needs_work: agent('claude@Work/sample/high') },
    });
    expect(created.writes).toEqual([
      [
        'POST',
        '/api/tickets',
        {
          worker_type: 'coding',
          employee_account_id: 'acc_work',
          stage_reviewers: { needs_brief: null, needs_work: agent('claude@acc_work/sample/high') },
        },
      ],
    ]);
    for (const [args, input, reason] of [
      [['ticket', 'create'], choice, 'Choose an account for claude'],
      [
        ['ticket', 'edit', 't_1'],
        { stage_reviewers: { needs_work: agent('claude/sample/') } },
        'Choose an account for claude',
      ],
      [
        ['subagent', 'start', '--backend', 'claude', '--title', 'Help', '--message', 'Read'],
        undefined,
        'Choose an account for claude',
      ],
      [
        ['manager', 'create', '--title', 'Help', '--backend', 'claude', '--model', 'sample'],
        undefined,
        'Choose an account for claude',
      ],
      [['memory', 'choices', '--notes-model', 'claude'], undefined, 'Choose an account for claude'],
      [
        ['schedule', 'edit', 'nightly', '--input-json', '-'],
        choice,
        'Choose an account for claude',
      ],
      [['ticket', 'restart-worker', 't_1', '--account', 'Nobody'], undefined, '"Personal", "Work"'],
      [
        ['ticket', 'restart-worker', 't_1', '--account', 'Team 2'],
        undefined,
        'The claude account "Team 2" is not signed in on Mac 1.',
      ],
      [
        ['schedule', 'edit', 'nightly', '--input-json', '-'],
        { employee_account: 'Team 2' },
        'not signed in on Mac 1',
      ],
      [
        ['ticket', 'edit', 't_1'],
        { stage_reviewers: { needs_work: agent('claude@Nobody/sample/') } },
        'claude has no account "Nobody"',
      ],
    ] as const) {
      const refused = await panels([...args], input);
      expect([refused.exit_code, refused.writes], args.join(' ')).toEqual([1, []]);
      expect(refused.stderr).toContain(reason);
    }
  } finally {
    request.mockRestore();
  }
});

// A refusal in the previous conversation must not disappear or look delivered.
test('ticket history --previous shows a refused message once in the old conversation', async () => {
  const refusal = {
    sequence: 7,
    created_at: 100,
    kind: 'prompt_delivery_refused',
    payload: {
      sender_label: 'owner',
      text: 'Check the file',
      refusal_reason: 'model_resolution_failed',
      refusal_detail: 'The model is disabled',
    },
  };
  const request = vi
    .spyOn(http, 'send')
    .mockResolvedValueOnce({
      conversation_id: 'conv_new',
      conversation_history: ['conv_first', 'conv_old', 'conv_new'].map((conversation_id) => ({
        conversation_id,
      })),
    })
    .mockResolvedValueOnce({
      events: [refusal],
      message_rows: { 7: 'prompt_refused' },
      has_more: false,
    });
  try {
    const result = await run(['ticket', 'history', 't_1', '--previous'], SERVER);
    expect(result).toMatchObject({
      exit_code: 0,
      stdout: '#7 1970-01-01 00:01 User [Not delivered · The model is disabled]: Check the file\n',
    });
    expect(request.mock.lastCall?.[2]).toBe('/api/conversation/conversations/conv_old/history');
    expect(request.mock.lastCall?.[3]?.params).toMatchObject({ message_rows: 1 });
  } finally {
    request.mockRestore();
  }
});
