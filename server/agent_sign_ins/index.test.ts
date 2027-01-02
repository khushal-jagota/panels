import { add_account, add_first_accounts } from '../agent_accounts/index.ts';
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Database } from '../core/database/contracts.ts';
import { PrivateTexts } from '../connections/private_texts.ts';
import { connection_paths } from '../connections/vault.ts';
import { save_machine_model_list } from '../conversation/backend_state.ts';
import { model } from '../conversation/snapshot/catalogs/readers.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { empty_machine_snapshot } from '../executor/catalog_relay.ts';
import { home_machine_id } from '../machines/home.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { apply } from '../tickets/core/apply.ts';
import { create, fixture, fixture_path, manager } from '../tests/ticket_fixture.ts';
import { AgentSignIns, uses_home_sign_ins } from './index.ts';
import { MachineSignIns } from './machine/index.ts';
import { TOKEN_SECONDS, open_test_openai } from './testing/openai.ts';
import { open_test_program } from './testing/program.ts';

let openai: Awaited<ReturnType<typeof open_test_openai>>;
let program: ReturnType<typeof open_test_program>;
let now = 0;
/** What the company of a key answers to a test. */
let company: () => Response | Promise<Response>;
let tests: Request[] = [];
beforeEach(async () => {
  now = Date.now();
  program = open_test_program();
  openai = await open_test_openai(() => now);
});
afterEach(() => {
  openai.close();
  program.close();
});

/** `agents` work on the machine of the home. */
function home(agents: readonly string[]) {
  const database = fixture();
  for (const agent of agents) {
    const { id } = create(database);
    database.write((tx) =>
      tx.run('UPDATE tickets SET employee_backend=?,employee_account_id=? WHERE id=?', [
        agent,
        agent,
        id,
      ]),
    );
  }
  const texts = new PrivateTexts(database, fixture_path(database), () => 1);
  const open = (may_renew: boolean) =>
    new AgentSignIns(database, texts, program.host, {
      now_ms: () => now,
      openai: openai.addresses,
      send: async (address, init) => {
        tests.push(new Request(address, init));
        return company();
      },
      may_renew: () => may_renew,
    });
  const sign_ins = open(true);
  const machine_id = database.read(home_machine_id);
  const sign_in = async () => {
    const address = await sign_ins.start('codex', { another_account: false });
    return sign_ins.finish('codex', openai.person_signs_in(address));
  };
  /** The program of the agent signs in and keeps it. */
  const program_signs_in = async () => {
    const address = await sign_ins.start('opencode', { another_account: false });
    return sign_ins.finish('opencode', program.person_signs_in(address));
  };
  /** A second home on the same data, which does not run the agents. */
  const second = open(false);
  return { database, sign_ins, second, machine_id, sign_in, program_signs_in };
}

// Risk: two renewals at one time use up the lasting sign-in, a machine without the mark gets a
// token, or a token or a key is readable in the database. Also proved here: a machine gets the
// sign-ins of its own agents, a second home on the same data renews nothing, and a lost key of the
// home stops nothing, and an older sign-in or key never replaces a newer one or a sign-out.
test('one sign-in gives each marked machine a token, one renewal serves all that ask, and each secret is sealed and is missing after its key is lost', async () => {
  const { database, sign_ins, second, machine_id, program_signs_in } = home([
    'codex',
    'claude',
    'oh_my_pi',
    'opencode',
  ]);
  const older = openai.person_signs_in(await sign_ins.start('codex', { another_account: false }));
  const newest = await sign_ins.start('codex', { another_account: false });
  await expect(sign_ins.finish('codex', older)).rejects.toThrow('from another sign-in');
  expect(sign_ins.list()[0]).toMatchObject({ state: 'none' });
  expect(await sign_ins.finish('codex', openai.person_signs_in(newest))).toEqual({
    state: 'signed_in',
    account_label: 'person@example.invalid',
  });

  await expect(sign_ins.material('codex', machine_id)).rejects.toThrow('its own sign-ins');
  database.write((tx) => {
    sign_ins.use_on(tx, machine_id);
    expect(sign_ins.state(tx, 'codex')).toBe('signed_in');
    expect(sign_ins.state(tx, 'claude')).toBe('none');
  });
  expect(database.read((sql) => uses_home_sign_ins(sql, machine_id))).toBe(true);
  const first = await sign_ins.material('codex', machine_id);
  expect(first).toMatchObject({
    secret: openai.state.secrets[0],
    ends_in_ms: TOKEN_SECONDS * 1000,
  });

  now += first.renew_in_ms!;
  expect((await second.material('codex', machine_id)).secret).toBe(first.secret);
  // The test service has no list of models, but the question for one needs a token too.
  await second.offers().catch(() => {});
  expect(openai.state.renewals).toBe(0);
  const both = await Promise.all([1, 2].map(() => sign_ins.material('codex', machine_id)));
  expect(both.map(({ secret }) => secret)).toEqual(Array(2).fill(openai.state.secrets[2]));
  expect(openai.state.renewals).toBe(1);
  // The renewal is no new sign-in of the person, so no agent goes on because of it.
  const signed_in_at = database.read((sql) => sign_ins.signed_in_at_ms(sql, 'codex'));
  expect([signed_in_at > 0, signed_in_at < now]).toEqual([true, true]);

  // A key is one secret for all machines too.
  const opus = { id: 'model', display_name: 'Model', line: 'opus' };
  company = () => Response.json({ data: [{ id: 'small', line: 'haiku' }, opus] });
  expect(await sign_ins.save_key('claude', ' invented-key\n')).toMatchObject({
    state: 'signed_in',
  });
  expect(tests.at(-1)!.headers.get('x-api-key')).toBe('invented-key');
  expect(sign_ins.list().find(({ backend_key }) => backend_key === 'claude')).toMatchObject({
    kind: 'key',
    company: 'Claude',
    pays: 'use',
    ends_at: null,
  });
  const offered = (await sign_ins.offers()).find(({ backend_key }) => backend_key === 'claude');
  expect(offered!.models.map(({ model_id }) => model_id)).toEqual(['model', 'small']);
  expect(await sign_ins.material('claude', machine_id)).toMatchObject({
    secret: 'invented-key',
    ends_in_ms: null,
  });
  await only_agents_that_work_there(database, sign_ins);
  // GitHub gives no list, so another machine of the person names the models besides "Auto".
  company = () =>
    Response.json({}, { headers: { 'github-authentication-token-expiration': '2100-01-01 UTC' } });
  await sign_ins.save_key('copilot', 'invented-key');
  database.write((tx) =>
    save_machine_model_list(
      tx,
      machine_id,
      {
        ...empty_machine_snapshot(parse_backend_instance_id('copilot')),
        available_models: ['auto', 'seen'].map((model_id) => model({ model_id })),
      },
      'copilot',
    ),
  );
  const copilot = (await sign_ins.offers()).find(({ backend_key }) => backend_key === 'copilot');
  expect(copilot!.models.map(({ model_id }) => model_id)).toEqual(['auto', 'seen']);
  expect(sign_ins.list().find(({ backend_key }) => backend_key === 'copilot')!.ends_at).toBe(
    Date.UTC(2100, 0) / 1000,
  );

  // One key of OpenAI serves three agents, and a sign-out of one ends it for all.
  company = () =>
    Response.json({
      data: [
        { id: 'gpt-5.6-sol', created: 1 },
        { id: 'gpt-6-sol', created: 2 },
        { id: 'gpt-6-realtime', created: 3 },
        { id: 'gpt-6-sol-2026-11-01', created: 4 },
        { id: 'text-embedding-3-large', created: 5 },
      ],
    });
  await sign_ins.save_key('maki', 'invented-openai-key');
  const sharing = (await sign_ins.offers()).filter(({ backend_key }) =>
    ['oh_my_pi', 'maki', 'mastracode'].includes(backend_key),
  );
  expect(sharing.map(({ models }) => models.map(({ model_id }) => model_id))).toEqual(
    Array(3).fill(['openai/gpt-6-sol', 'openai/gpt-5.6-sol']),
  );
  const listed = sign_ins
    .list()
    .filter(({ company, kind }) => company === 'OpenAI' && kind === 'key');
  expect(listed.map(({ agents }) => agents)).toEqual(
    Array(3).fill(listed.map((one) => one.backend_key)),
  );
  await expect(sign_ins.sign_out('mastracode')).rejects.toMatchObject({
    detail: { task_count: 1 },
  });
  database.write((tx) => {
    tx.run('UPDATE tickets SET done_at=1');
    tx.run("UPDATE managers SET settled=1 WHERE id<>'chief'");
  });
  await sign_ins.sign_out('mastracode');
  await expect(sign_ins.material('oh_my_pi', machine_id)).rejects.toMatchObject({
    code: 'agent_sign_in_needed',
  });

  // Risk: the files of a program are open to others, or stay after a sign-out.
  const { folder } = program.host;
  program.order({ token_seconds: 120 });
  expect(await program_signs_in()).toEqual({
    state: 'signed_in',
    account_label: 'person@example.invalid',
  });
  const own = join(folder, 'opencode');
  expect(readdirSync(folder)).toEqual(['opencode']);
  expect(statSync(own).mode & 0o777).toBe(0o700);
  for (const entry of readdirSync(own, { recursive: true, withFileTypes: true }))
    if (entry.isFile())
      expect(statSync(join(entry.parentPath, entry.name)).mode & 0o777).toBe(0o600);
  program.order({ token_seconds: 3600 });
  const renewals = program.calls('renewal');
  await expect(second.material('opencode', machine_id)).rejects.toThrow('does not renew');
  expect(program.calls('renewal')).toBe(renewals);
  const given = await Promise.all([1, 2, 3].map(() => sign_ins.material('opencode', machine_id)));
  expect(program.calls('renewal')).toBe(renewals + 1);
  expect(new Set(given.map(({ secret }) => secret)).size).toBe(1);
  openai.state.secrets.push(given[0]!.secret);

  const saved = JSON.stringify(
    database.read((sql) => sql.all('SELECT * FROM connection_private_texts')),
  );
  for (const secret of [...openai.state.secrets, 'invented-key'])
    expect(saved).not.toContain(secret);
  // The browser of the person runs on the home, so the answer comes by itself.
  const back = openai.person_signs_in(await sign_ins.start('codex', { another_account: false }));
  expect(await (await fetch(back)).text()).toContain('You are signed in');
  expect((await sign_ins.material('codex', machine_id)).secret).toBe(openai.state.secrets[5]);
  await expect(fetch(back)).rejects.toThrow();
  await sign_ins.sign_out('opencode');
  expect(program.calls('auth logout openai login')).toBe(1);
  expect(existsSync(own)).toBe(false);
  await sign_ins.sign_out('codex');
  expect(sign_ins.list()[0]).toMatchObject({ state: 'ended', task_count: 0 });
  a_lost_key_stops_nothing(database);
  await the_newest_sign_in_counts();
}, 20_000);

/** The older answer comes last, after a sign-out or a newer sign-in. */
async function the_newest_sign_in_counts() {
  const { database, sign_ins, machine_id, sign_in, program_signs_in } = home([
    'codex',
    'claude',
    'opencode',
  ]);
  const state = (agent: string) => database.read((sql) => sign_ins.state(sql, agent));
  const secret = async (agent: string) => (await sign_ins.material(agent, machine_id)).secret;
  /** OpenAI holds back its answer to `ask` until `meanwhile` is done. */
  const late_openai = async <T>(ask: () => Promise<T>, meanwhile: () => Promise<unknown>) => {
    const answer = Promise.withResolvers<void>();
    const { held } = openai.state;
    openai.state.hold = answer.promise;
    const asked = Promise.allSettled([ask()]);
    await vi.waitFor(() => expect(openai.state.held).toBe(held + 1), 5000);
    openai.state.hold = null;
    await meanwhile();
    answer.resolve();
    return (await asked)[0];
  };
  const refused = (message: string) => ({
    status: 'rejected',
    reason: { message: expect.stringContaining(message) },
  });
  expect(await late_openai(sign_in, () => sign_ins.sign_out('codex'))).toMatchObject(
    refused('You signed out'),
  );
  expect(state('codex')).toBe('none');
  const start = () => sign_ins.start('codex', { another_account: false });
  expect(await late_openai(sign_in, start)).toMatchObject(refused('a newer sign-in'));
  expect(state('codex')).toBe('none');
  expect(await late_openai(sign_in, sign_in)).toMatchObject(refused('a newer sign-in'));

  const works = () => Response.json({ data: [] });
  /** The company holds back its answer to `ask` until `meanwhile` is done. */
  const late_company = async <T>(
    ask: () => Promise<T>,
    meanwhile: () => Promise<unknown>,
    response = works(),
  ) => {
    const answer = Promise.withResolvers<Response>();
    company = () => answer.promise;
    const asked = Promise.allSettled([ask()]);
    company = works;
    await meanwhile();
    answer.resolve(response);
    return (await asked)[0];
  };
  const give = (key: string) => () => sign_ins.save_key('claude', key);
  expect(await late_company(give('older-key'), () => sign_ins.sign_out('claude'))).toMatchObject(
    refused('You signed out'),
  );
  expect(state('claude')).toBe('none');
  expect(await late_company(give('older-key'), give('newest-key'))).toMatchObject(
    refused('a newer key'),
  );

  // A sign-out also ends a sign-in that is just opening.
  const open = () => sign_ins.start('opencode', { another_account: false });
  const opening = open();
  await sign_ins.sign_out('opencode');
  const back = program.person_signs_in(await opening);
  await expect(sign_ins.finish('opencode', back)).rejects.toThrow('No sign-in is open');

  database.write((tx) => sign_ins.use_on(tx, machine_id));
  // The newer sign-in got its tokens first.
  expect(await secret('codex')).toBe(openai.state.secrets.at(-4));
  expect(await secret('claude')).toBe('newest-key');
  // The person gives the same key again while the home tests it.
  now += 11 * 60_000;
  const refusal = Response.json({}, { status: 401 });
  expect(await late_company(() => secret('claude'), give('newest-key'), refusal)).toMatchObject({
    value: 'newest-key',
  });
  expect(database.read((sql) => sign_ins.signed_in_at_ms(sql, 'claude'))).toBe(now);

  // Two starts at one time: the program of the older one must not run on.
  now = Date.now();
  const [first, second] = (await Promise.all([open(), open()])).map(program.person_signs_in);
  await expect(fetch(first!)).rejects.toThrow();
  await sign_ins.finish('opencode', second!);
  // The older sign-in is approved, and its program is slow to give the token.
  program.order({ token_seconds: 200, renewal: 'slow' });
  const renewals = program.calls('renewal');
  const older = Promise.allSettled([program_signs_in()]);
  await vi.waitFor(() => expect(program.calls('renewal')).toBe(renewals + 1), 5000);
  program.order({ token_seconds: 200, renewal: 'works' });
  expect(await program_signs_in()).toMatchObject({ state: 'signed_in' });
  expect((await older)[0]).toMatchObject(refused('A newer sign-in or a sign-out'));
  // The home gives up a sign-in while the person makes a new one.
  program.order({ renewal: 'refused' });
  now = Date.now() + 201_000;
  await expect(secret('opencode')).rejects.toMatchObject({ code: 'retry_later' });
  now += 16 * 60_000;
  const ask = () => secret('opencode');
  const sign_in_again = () => {
    program.order({ token_seconds: 3600, renewal: 'works' });
    return program_signs_in();
  };
  expect(await late_openai(ask, sign_in_again)).toMatchObject({ reason: { code: 'retry_later' } });
  expect(state('opencode')).toBe('signed_in');
}

function a_lost_key_stops_nothing(database: Database) {
  const name = 'agent_key:invented';
  const path = fixture_path(database);
  const texts = new PrivateTexts(database, path, () => 1);
  expect(texts.open(name)).toBeNull();
  texts.save(name, 'first');
  texts.save(name, 'invented secret');
  expect(new PrivateTexts(database, path, () => 2).open(name)).toBe('invented secret');
  const rows = database.read((sql) =>
    sql.all('SELECT * FROM connection_private_texts WHERE name=?', [name]),
  );
  expect(rows).toHaveLength(1);
  expect(JSON.stringify(rows)).not.toContain('invented secret');

  rmSync(connection_paths(path).key);
  expect(texts.open(name)).toBeNull();
  texts.save(name, 'after the loss');
  expect(texts.open(name)).toBe('after the loss');
  texts.remove(name);
  expect(texts.open(name)).toBeNull();
}

/** Codex and Claude have a sign-in. The machine has one Ticket. */
async function only_agents_that_work_there(database: Database, sign_ins: AgentSignIns) {
  const machine_id = ORIGINAL_MAC_MACHINE_ID;
  const ticket = create(database);
  const edit = (values: string) =>
    database.write((tx) => tx.run(`UPDATE tickets SET ${values} WHERE id=?`, [ticket.id]));
  edit(`machine_id='${machine_id}',employee_backend='codex',employee_account_id='codex'`);
  database.write((tx) => sign_ins.use_on(tx, machine_id));
  const gets = async (...agents: string[]) => {
    for (const agent of ['codex', 'claude']) {
      const answer = sign_ins.material(agent, machine_id);
      if (agents.includes(agent)) expect((await answer).secret).toBeTruthy();
      else await expect(answer).rejects.toMatchObject({ code: 'agent_sign_in_needed' });
    }
  };
  await gets('codex');
  database.write((tx) =>
    apply(tx, 'employee_configuration', ticket.id, {
      employee_backend: 'claude',
      employee_launch_model: 'model',
      employee_launch_reasoning_effort: null,
      employee_account_id: 'claude',
      now: 1,
    }),
  );
  await gets('claude');
  // The machine must lose access to the first login when only the other one works there.
  const second = database.write((tx) => {
    add_first_accounts(tx, 0);
    return add_account(tx, { program: 'claude', name: 'Studio', now: 1 }).account_id;
  });
  await sign_ins.save_key(second, 'invented-second');
  await expect(sign_ins.material(second, machine_id)).rejects.toMatchObject({
    code: 'agent_sign_in_needed',
  });
  database.write((tx) =>
    tx.run('UPDATE tickets SET employee_account_id=? WHERE id=?', [second, ticket.id]),
  );
  await gets();
  expect((await sign_ins.material(second, machine_id)).secret).toBe('invented-second');
  await expect(sign_ins.sign_out(second)).rejects.toThrow('1 task');
  edit("employee_account_id='claude'");
  await sign_ins.sign_out(second);
  await gets('claude');
  // An agent reviews from the proposal until its process stops, which can be after its decision.
  const { stage } = ticket;
  edit(
    `stage_reviewers='${JSON.stringify({ [stage]: { kind: 'agent', id: 'codex@codex/model/' } })}'`,
  );
  await gets('claude');
  edit(`pending_proposal='{}'`);
  await gets('claude', 'codex');
  database.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,account_id,workspace_folder,access,created_at) VALUES('review','codex','codex','/','full',0)",
    );
    tx.run(
      "INSERT INTO machine_runs(conversation_id,executor_incarnation,child_id,principal_kind,principal_id,turn_number,delivery_uncertain,stop_state,machine_id) VALUES('review','one','one','reviewer','one',1,0,'open',?)",
      [machine_id],
    );
  });
  edit('pending_proposal=NULL');
  await gets('claude', 'codex');
  database.write((tx) => tx.run("UPDATE machine_runs SET stop_state='stopping'"));
  await gets('claude');
  const id = manager(database, 'Manager');
  database.write((tx) => {
    tx.run("UPDATE managers SET manager_backend='codex',manager_account_id='codex' WHERE id=?", [
      id,
    ]);
    tx.run('INSERT INTO agents(agent_key,machine_id) VALUES(?,?)', [`manager_${id}`, machine_id]);
  });
  await gets('claude', 'codex');
}

/** OpenAI answers 400 to an ended token, and no agent asks for a new one after that. */
async function a_sleep_gives_no_ended_token(sign_ins: AgentSignIns, machine_id: string) {
  const asleep = vi.spyOn(performance, 'now');
  const machine = new MachineSignIns({
    folder: join(program.host.folder, '..'),
    ask: (agent) => sign_ins.material(agent, machine_id),
  });
  machine.use(true);
  const agent = machine.for_agent('codex')!;
  const answer = async (secret: string | null) =>
    (
      await fetch(`${openai.addresses.api}/models`, {
        headers: { authorization: `Bearer ${secret}` },
      })
    ).status;
  const before = await agent.secret();
  expect(await answer(before)).toBe(200);
  // Only the clock of the home goes on in the sleep. The box was awake for 30 seconds before it.
  now += TOKEN_SECONDS * 1000;
  asleep.mockReturnValue(performance.now() + 30_000);
  expect(await answer(before)).toBe(400);
  expect(await answer(await agent.secret())).toBe(200);
  asleep.mockRestore();
}

/** Codex renews in the home, and OpenCode in its own program. Each renewal uses up the last one. */
async function a_stop_loses_no_renewal(parts: ReturnType<typeof home>) {
  const { sign_ins, second, machine_id, sign_in, program_signs_in } = parts;
  now = Date.now();
  program.order({ renewal: 'works', token_seconds: 200 });
  await program_signs_in();
  await sign_in();
  now += TOKEN_SECONDS * 1000;
  program.order({ renewal: 'slow', token_seconds: 3 * TOKEN_SECONDS });
  const answer = Promise.withResolvers<void>();
  openai.state.hold = answer.promise;
  const [codex, opencode] = [openai.state.renewals, program.calls('renewal')];
  const asked = ['codex', 'opencode'].map((agent) => sign_ins.material(agent, machine_id));
  const given = Promise.allSettled(asked);
  await vi.waitFor(() => {
    expect(openai.state.renewals).toBe(codex + 1);
    expect(program.calls('renewal')).toBe(opencode + 1);
  });
  // The stop of the server does these two in this order.
  program.host.one_shot_children.seal();
  let closed = false;
  const closing = sign_ins.close().then(() => (closed = true));
  // The program of OpenCode is not killed, and it saves its new sign-in.
  expect((await asked[1]!).secret).toMatch(/^invented-/);
  expect(closed).toBe(false);
  answer.resolve();
  await closing;
  // The next server reads the new sign-in. The old one is used up.
  expect((await second.material('codex', machine_id)).secret).toBe(openai.state.secrets.at(-2));
  expect(await given).toMatchObject(Array(2).fill({ status: 'fulfilled' }));
}

// Risk: a short fault of a company signs the home out, or a sign-in or a key that it refused is
// tried again and again. Also proved here: a machine gives no token that ended while it slept, and a
// stop of the server loses no renewal that runs.
test('a fault of a company keeps the sign-in, and a refused one asks for a person', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const parts = home(['codex', 'claude', 'opencode']);
  const { database, sign_ins, machine_id, sign_in, program_signs_in } = parts;
  database.write((tx) => sign_ins.use_on(tx, machine_id));
  await sign_in();
  await a_sleep_gives_no_ended_token(sign_ins, machine_id);
  const { secret, renew_in_ms, ends_in_ms } = await sign_ins.material('codex', machine_id);
  now += renew_in_ms!;
  openai.state.refusal = { status: 500, error: 'server_error' };
  expect((await sign_ins.material('codex', machine_id)).secret).toBe(secret);
  now += ends_in_ms!;
  await expect(sign_ins.material('codex', machine_id)).rejects.toMatchObject({
    code: 'retry_later',
  });
  expect(sign_ins.list()[0]).toMatchObject({ state: 'signed_in' });

  openai.state.refusal = { status: 400, error: 'refresh_token_reused' };
  const tries = openai.state.renewals;
  for (let ask = 0; ask < 3; ask++)
    await expect(sign_ins.material('codex', machine_id)).rejects.toMatchObject({
      code: 'agent_sign_in_needed',
    });
  expect(openai.state.renewals).toBe(tries + 1);
  expect(sign_ins.list()[0]).toMatchObject({ state: 'ended' });
  expect(database.read((sql) => sign_ins.state(sql, 'codex'))).toBe('ended');
  expect(await sign_ins.offers()).toEqual([]);
  openai.state.refusal = null;
  await sign_in();
  expect((await sign_ins.material('codex', machine_id)).secret).toBe(openai.state.secrets.at(-2));

  company = () => Response.json({}, { status: 500 });
  await expect(sign_ins.save_key('claude', 'invented-key')).rejects.toMatchObject({
    code: 'retry_later',
  });
  company = () => Response.json({ data: [] });
  await sign_ins.save_key('claude', 'invented-key');
  const ask = () => sign_ins.material('claude', machine_id);
  const a_day = 24 * 60 * 60_000;
  company = () => Promise.reject(new Error('No answer.'));
  now += a_day;
  expect((await ask()).secret).toBe('invented-key');
  company = () => Response.json({}, { status: 401 });
  now += a_day;
  tests = [];
  await Promise.all(
    [1, 2, 3].map(() => expect(ask()).rejects.toMatchObject({ code: 'agent_sign_in_needed' })),
  );
  now += a_day;
  await expect(ask()).rejects.toMatchObject({ code: 'agent_sign_in_needed' });
  expect(tests).toHaveLength(1);
  await expect(sign_ins.save_key('claude', 'other-key')).rejects.toMatchObject({
    code: 'agent_key_refused',
  });
  company = () => Response.json({ data: [] });
  await sign_ins.save_key('claude', 'other-key');
  expect((await ask()).secret).toBe('other-key');
  expect(database.read((sql) => sign_ins.signed_in_at_ms(sql, 'claude'))).toBe(now);

  // The home must have the program of the agent, in a version that can sign in.
  await expect(sign_ins.start('pi_coding_agent', { another_account: false })).rejects.toThrow(
    'Pi is not installed on the home.',
  );
  now = Date.now();
  program.order({ version: '1.19.6' });
  await expect(program_signs_in()).rejects.toThrow('The home has OpenCode 1.19.6. Update it');
  program.order({ version: '2.6.7', token_seconds: 200 });
  await program_signs_in();
  program.order({ renewal: 'broken' });
  const borrowed = () => sign_ins.material('opencode', machine_id);
  const present = await borrowed();
  expect((await borrowed()).secret).toBe(present.secret);
  expect(program.calls('renewal')).toBe(2);
  now = Date.now() + 201_000;
  await expect(borrowed()).rejects.toMatchObject({ code: 'retry_later' });
  program.order({ renewal: 'refused' });
  now += 31_000;
  await expect(borrowed()).rejects.toMatchObject({ code: 'retry_later' });
  now += 15 * 60_000;
  await expect(borrowed()).rejects.toMatchObject({ code: 'agent_sign_in_needed' });
  expect(sign_ins.list().find(({ backend_key }) => backend_key === 'opencode')).toMatchObject({
    state: 'ended',
    company: 'ChatGPT',
  });
  for (const token of [...openai.state.secrets, present.secret, 'invented-key', 'other-key'])
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
  await a_stop_loses_no_renewal(parts);
});

test('two Codex accounts renew separately and keep separate sign-ins when the home reopens', async () => {
  const { database, sign_ins, second, machine_id, sign_in } = home(['codex']);
  const id = database.write((tx) => {
    add_first_accounts(tx, 0);
    sign_ins.use_on(tx, machine_id);
    const added = add_account(tx, { program: 'codex', name: 'Studio', now: 1 });
    const ticket = tx.get<{ id: string }>('SELECT id FROM tickets LIMIT 1')!;
    tx.run('UPDATE tickets SET employee_account_id=? WHERE id=?', [added.account_id, ticket.id]);
    return added.account_id;
  });
  await sign_in();
  const url = await sign_ins.start(id, { another_account: true });
  await sign_ins.finish(id, openai.person_signs_in(url));
  const read = () => sign_ins.material(id, machine_id);
  const added = await read();
  expect(added.secret).toBe(openai.state.secrets[2]);
  now += added.renew_in_ms!;
  const renewed = await read();
  expect(renewed.secret).not.toBe(added.secret);
  expect((await second.material(id, machine_id)).secret).toBe(renewed.secret);
  database.write((tx) =>
    tx.run("UPDATE tickets SET employee_account_id='codex' WHERE employee_account_id=?", [id]),
  );
  expect((await sign_ins.material('codex', machine_id)).secret).not.toBe(renewed.secret);
  expect(openai.state.renewals).toBe(2);
  database.write((tx) => tx.run('UPDATE agent_accounts SET removed_at=1 WHERE account_id=?', [id]));
  await sign_ins.forget_removed(id);
  expect(database.read((sql) => sign_ins.state(sql, id))).toBe('none');
  expect(database.read((sql) => sign_ins.state(sql, 'codex'))).toBe('signed_in');
});
