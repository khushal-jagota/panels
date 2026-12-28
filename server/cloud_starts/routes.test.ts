import { expect, test, vi } from 'vitest';
import { issue_launch_token } from '../agent_identity/data.ts';
import { createApp } from '../app.ts';
import { createCredentialRequestRoutes } from '../connections/keys/requests/routes.ts';
import { CredentialRequestOperations } from '../connections/keys/requests/service.ts';
import { ConversationRoleMaterials, ConversationStartRequest } from '../conversation/contracts.ts';
import { ConversationHttpWriteScope } from '../conversation/http/writes.ts';
import { loadConfig } from '../core/config.ts';
import { setup } from '../tests/conversation_core_fixture.ts';
import { create } from '../tests/ticket_fixture.ts';
import { create_cloud_start_routes } from './routes.ts';

const ADDRESS = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire';
const TOKEN = 'an-invented-token';

async function home() {
  const { database, database_path, core } = setup();
  database.write((tx) =>
    tx.run("INSERT INTO projects(id,name,created_at,updated_at) VALUES('shop','Shop',1,1)"),
  );
  const fetch = vi.fn<typeof globalThis.fetch>(async () =>
    Response.json({ claude_code_session_id: 'session_1' }),
  );
  const operations = new CredentialRequestOperations({
    ...{ database, core, writes: new ConversationHttpWriteScope(), now: () => 100 },
  });
  const config = loadConfig(undefined, { PLAN_TEST_MODE: '1', PLAN_DB_PATH: database_path });
  config.db_path = `${database_path}.home/db.sqlite`;
  const app = await createApp(config, {
    database,
    areas: [
      { prefix: '/api', routes: createCredentialRequestRoutes(operations) },
      { prefix: '', routes: create_cloud_start_routes(operations, fetch) },
    ],
  });
  const ticket = async (id: string, agent = 'claude_cloud') => {
    const { id: ticket_id } = create(database);
    await core.start_conversation(
      new ConversationStartRequest({
        ...{ account_id: null, conversation_id: id, model: 'model', workspace_folder: '/work' },
        role_materials: new ConversationRoleMaterials({
          role_text: 'Count.',
          identity_environment_variables: [
            ['PLAN_ACTOR', 'worker'],
            ['PLAN_TICKET_ID', ticket_id],
          ],
        }),
      }),
    );
    database.write((tx) => {
      tx.run(
        "UPDATE tickets SET conversation_id=?,employee_backend=?,project_id='shop' WHERE id=?",
        [...[id, agent, ticket_id]],
      );
      tx.run('INSERT INTO ticket_conversations(conversation_id,ticket_id) VALUES (?,?)', [
        ...[id, ticket_id],
      ]);
    });
    const headers = { Authorization: `Bearer ${issue_launch_token(database, id)}` };
    return async (card: string | null = null) =>
      (
        await app.inject({
          ...{ method: 'POST', url: '/api/cloud-starts', headers },
          payload: { text: 'name code', card },
        })
      ).json();
  };
  const answer = async (card: string, action: 'save' | 'reject') =>
    (
      await app.inject({
        ...{ method: 'POST', url: `/api/credentials/requests/${card}/${action}` },
        payload:
          action === 'save'
            ? {
                name: 'A name of the person',
                value: { address: ADDRESS, token: TOKEN },
                expected_revision: null,
              }
            : {},
      })
    ).json();
  const card_state = async (card: string) =>
    (await app.inject({ url: `/api/credentials/requests/${card}` })).json().state;
  return { ticket, answer, card_state, fetch, sent: vi.spyOn(core, 'send') };
}

test('the first start asks for the key of the project, and later starts of all its Tickets use it', async () => {
  const { ticket, answer, card_state, fetch, sent } = await home();
  const first = await ticket('first');
  const second = await ticket('second');
  const { state, card } = await first();
  expect(state).toBe('waits');
  expect(await first()).toEqual({ state, card });
  const other = await second();
  expect(await answer(card, 'save')).toMatchObject({ state: 'saved', delivery: null });
  expect(fetch).not.toHaveBeenCalled();
  expect(await first(card)).toEqual({ state: 'started', task: 'session_1' });
  expect(await second(other.card)).toEqual({ state: 'started', task: 'session_1' });
  expect(await card_state(other.card)).toBe('reused');
  const [address, request] = fetch.mock.calls[0]!;
  expect(address).toBe(ADDRESS);
  expect(request).toMatchObject({
    headers: { authorization: `Bearer ${TOKEN}` },
    body: '{"text":"name code"}',
  });
  // Nothing about the key goes to the cloud.
  expect(sent).not.toHaveBeenCalled();
});

test('a declined card ends this start, and the next one asks again', async () => {
  const { ticket, answer } = await home();
  const start = await ticket('first');
  const { card } = await start();
  await answer(card, 'reject');
  expect(await start(card)).toMatchObject({ state: 'refused' });
  const next = await start();
  expect(next.state).toBe('waits');
  expect(next.card).not.toBe(card);
});

// Risk: another Worker of the project starts tasks with the key.
test('only a Ticket whose agent is such a cloud can start', async () => {
  const { ticket, fetch } = await home();
  const start = await ticket('first', 'codex');
  expect((await start()).error.code).toBe('agent_forbidden');
  expect(fetch).not.toHaveBeenCalled();
});

test('each end of the request has its own meaning, and none names the token', async () => {
  const { ticket, answer, fetch } = await home();
  const start = await ticket('first');
  await answer((await start()).card, 'save');
  const says = async (response: () => Response) => {
    fetch.mockImplementationOnce(async () => response());
    const said = await start();
    expect(JSON.stringify(said)).not.toMatch(/invented-token|trig_1/);
    return said;
  };
  expect(await says(() => new Response('', { status: 503 }))).toEqual({ state: 'unknown' });
  expect(
    await says(() => {
      throw new Error(`no answer from ${ADDRESS}`);
    }),
  ).toEqual({ state: 'unknown' });
  expect(await says(() => new Response('', { status: 401 }))).toMatchObject({ state: 'refused' });
  expect(
    await says(() => new Response('', { status: 429, headers: { 'retry-after': '600' } })),
  ).toMatchObject({ words: 'Claude permits no more starts now. Try again in 10 minutes.' });
  expect(await says(() => Response.json({ done: true }))).toEqual({ state: 'changed' });
});
