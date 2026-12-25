import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { PrivateTexts } from '../connections/private_texts.ts';
import { home_machine_id } from '../machines/home.ts';
import { fixture, fixture_path } from '../tests/ticket_fixture.ts';
import { AgentSignIns, uses_home_sign_ins } from './index.ts';
import { TOKEN_SECONDS, open_test_openai } from './testing/openai.ts';

let openai: Awaited<ReturnType<typeof open_test_openai>>;
let now = Date.now();
beforeEach(async () => {
  openai = await open_test_openai(() => now);
});
afterEach(() => openai.close());

function home() {
  const database = fixture();
  const texts = new PrivateTexts(database, fixture_path(database), () => 1);
  const sign_ins = new AgentSignIns(database, texts, {
    now_ms: () => now,
    openai: openai.addresses,
  });
  const machine_id = database.read(home_machine_id);
  const sign_in = () => {
    const address = sign_ins.start('codex', { another_account: false });
    return sign_ins.finish('codex', openai.person_signs_in(address));
  };
  return { database, sign_ins, machine_id, sign_in };
}

// Risk: two renewals at one time use up the lasting sign-in, a machine without the mark gets a
// token, or a token is readable in the database.
test('one sign-in gives each marked machine a token, and one renewal serves all that ask', async () => {
  const { database, sign_ins, machine_id } = home();
  const older = openai.person_signs_in(sign_ins.start('codex', { another_account: false }));
  const newest = sign_ins.start('codex', { another_account: false });
  await expect(sign_ins.finish('codex', older)).rejects.toThrow('from another sign-in');
  expect(sign_ins.list()).toMatchObject([{ state: 'none' }]);
  expect(await sign_ins.finish('codex', openai.person_signs_in(newest))).toEqual({
    state: 'signed_in',
    account_label: 'person@example.invalid',
  });

  await expect(sign_ins.material('codex', machine_id)).rejects.toThrow('its own sign-ins');
  database.write((tx) => {
    sign_ins.use_on(tx, machine_id);
    expect(sign_ins.is_signed_in(tx, 'codex')).toBe(true);
    expect(sign_ins.is_signed_in(tx, 'claude')).toBe(false);
  });
  expect(database.read((sql) => uses_home_sign_ins(sql, machine_id))).toBe(true);
  const first = await sign_ins.material('codex', machine_id);
  expect(first).toMatchObject({
    secret: openai.state.secrets[0],
    ends_in_ms: TOKEN_SECONDS * 1000,
  });

  now += first.renew_in_ms!;
  const both = await Promise.all([1, 2].map(() => sign_ins.material('codex', machine_id)));
  expect(both.map(({ secret }) => secret)).toEqual(Array(2).fill(openai.state.secrets[2]));
  expect(openai.state.renewals).toBe(1);

  const saved = JSON.stringify(
    database.read((sql) => sql.all('SELECT * FROM connection_private_texts')),
  );
  for (const secret of openai.state.secrets) expect(saved).not.toContain(secret);
  // The browser of the person runs on the home, so the answer comes by itself.
  const back = openai.person_signs_in(sign_ins.start('codex', { another_account: false }));
  expect(await (await fetch(back)).text()).toContain('You are signed in');
  expect((await sign_ins.material('codex', machine_id)).secret).toBe(openai.state.secrets[4]);
  await expect(fetch(back)).rejects.toThrow();
  await sign_ins.sign_out('codex');
  expect(sign_ins.list()).toMatchObject([{ state: 'ended', task_count: 0 }]);
});

// Risk: a short fault of OpenAI signs the home out, or a used-up sign-in is tried again and again.
test('a fault of OpenAI keeps the sign-in, and a used-up one asks for a person', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const { database, sign_ins, machine_id, sign_in } = home();
  database.write((tx) => sign_ins.use_on(tx, machine_id));
  await sign_in();
  const { secret, renew_in_ms, ends_in_ms } = await sign_ins.material('codex', machine_id);
  now += renew_in_ms!;
  openai.state.refusal = { status: 500, error: 'server_error' };
  expect((await sign_ins.material('codex', machine_id)).secret).toBe(secret);
  now += ends_in_ms!;
  await expect(sign_ins.material('codex', machine_id)).rejects.toMatchObject({
    code: 'retry_later',
  });
  expect(sign_ins.list()).toMatchObject([{ state: 'signed_in' }]);

  openai.state.refusal = { status: 400, error: 'refresh_token_reused' };
  const tries = openai.state.renewals;
  for (let ask = 0; ask < 3; ask++)
    await expect(sign_ins.material('codex', machine_id)).rejects.toMatchObject({
      code: 'agent_sign_in_needed',
    });
  expect(openai.state.renewals).toBe(tries + 1);
  expect(sign_ins.list()).toMatchObject([{ state: 'ended' }]);
  expect(database.read((sql) => sign_ins.is_signed_in(sql, 'codex'))).toBe(false);
  expect(await sign_ins.offers()).toEqual([]);
  openai.state.refusal = null;
  await sign_in();
  expect((await sign_ins.material('codex', machine_id)).secret).toBe(openai.state.secrets.at(-2));
  for (const token of openai.state.secrets)
    expect(JSON.stringify(warn.mock.calls)).not.toContain(token);
});
