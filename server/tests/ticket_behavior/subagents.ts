import { expect, vi } from 'vitest';
import { subagent_key, subagents } from '../../agent_identity/subagents.ts';
import {
  AgentMessageCompleted,
  BackendPermissionAsk,
  PermissionAskRaised,
} from '../../conversation/backends/contracts.ts';
import { PromptDeliveryMode } from '../../conversation/contracts.ts';
import { text_message_content } from '../../conversation/message_content.ts';
import type { SqliteProcessConversationSystem } from '../../conversation/system.ts';
import type { ConnectionCardRowBody } from '../../shared/conversationView.ts';
import { type Actor, type World } from './driver.ts';

const ok = async (answer: ReturnType<Actor['request']>, status = 200) => {
  const response = await answer;
  expect(response.status, JSON.stringify(response.body)).toBe(status);
  return response.body;
};
const soon = <T>(check: () => T | Promise<T>) => vi.waitFor(check, { timeout: 8_000 });

/** Runs inside a case of `stage_flow.test.ts`. */
export async function check_subagents(
  world: World,
  cards: (world: World) => ConnectionCardRowBody[],
): Promise<void> {
  const ticket = await world.create({ ceiling: 'needs_implementation' });
  await world.settle();
  const worker = world.worker(ticket);
  // A restart replaces the services.
  const core = () => world.services().conversationSystem!;
  const all = () => world.services().database.read((sql) => subagents(sql));
  const start = async (title: string, program = 'codex') => {
    const { subagent_id } = await ok(
      worker.request('POST', '/subagents', {
        program,
        account_id: program,
        title,
        task: `Task of ${title}`,
      }),
      201,
    );
    const { conversation_id } = all().find((one) => one.subagent_id === subagent_id)!;
    await soon(async () => expect(await core().is_running(conversation_id)).toBe(true));
    return { subagent_id, conversation_id, agent: world.agent(conversation_id) };
  };
  const works = async () =>
    (await ok(worker.request('GET', '/subagents'))).subagents
      .filter(({ works }: { works: boolean }) => works)
      .map(({ subagent_id }: { subagent_id: string }) => subagent_id);
  const report = async (conversation_id: string, text: string) => {
    const child = world.child(conversation_id);
    await child.emit(new AgentMessageCompleted({ content: text_message_content(text) }));
    await child.finish();
  };
  const heard = async (...texts: string[]) =>
    await soon(() => {
      const to_worker = world.deliveries.filter(({ to }) => to === `ticket:${ticket}`).at(-1)!;
      for (const text of texts) expect(to_worker.text).toContain(text);
    });

  // Risk: a stop finds no row of the first sub-agent, and it starts after the stop.
  const asker = world
    .services()
    .database.read((sql) =>
      sql.get<{ conversation_id: string }>('SELECT conversation_id FROM tickets WHERE id=?', [
        ticket,
      ]),
    )!.conversation_id;
  const stop_beside = async (
    step: 'start_conversation' | 'record_events_transaction',
    route: string,
    body: Record<string, string>,
  ) => {
    const system = core() as SqliteProcessConversationSystem;
    const real = (system[step] as (...options: unknown[]) => Promise<never>).bind(system);
    const spy = vi.spyOn(system, step).mockImplementationOnce((async (...options: unknown[]) => {
      await system.end_subagents(asker, 'kill');
      return await real(...options);
    }) as never);
    const answer = await worker.request('POST', route, body);
    spy.mockRestore();
    expect(answer.body.error?.message).toBe('The agent that asked was stopped.');
    expect(await works()).toEqual([]);
    for (const { conversation_id } of all())
      await soon(async () => expect(await system.is_running(conversation_id)).toBe(false));
  };
  expect(all()).toEqual([]);
  // The HTTP route must not select a login for an incomplete or mismatched order.
  for (const account_id of [undefined, '', 'acc_missing']) {
    const response = await worker.request('POST', '/subagents', {
      program: 'codex',
      account_id,
      title: 'Missing',
      task: 'Read',
    });
    expect(response.status).toBe(400);
    expect(response.body.error.message).toMatch(/account/i);
    expect(all()).toEqual([]);
  }
  await stop_beside('start_conversation', '/subagents', {
    program: 'codex',
    account_id: 'codex',
    title: 'x',
    task: 'x',
  });
  await stop_beside('record_events_transaction', `/subagents/${all()[0]!.subagent_id}/message`, {
    text: 'x',
  });

  // Two at once, each with its own identity. They speak for nobody and start nobody.
  const one = await start('First look');
  const two = await start('Second look');
  expect(await works()).toEqual([one.subagent_id, two.subagent_id]);
  for (const { agent } of [one, two])
    for (const [route, body] of [
      ['/subagents', { program: 'codex', account_id: 'codex', title: 'x', task: 'x' }],
      [`/subagents/${one.subagent_id}/stop`, {}],
      [`/tickets/${ticket}/propose`, { body: 'x' }],
      ['/messages/send', { target: { kind: 'owner', id: 'owner' }, message: 'x' }],
    ] as const)
      expect((await agent.request('POST', route, body)).body.error?.code, route).toBe(
        'agent_forbidden',
      );

  // The report wakes the agent that asked, and a message lets the sub-agent go on.
  await report(one.conversation_id, 'All is well.');
  await heard('“', 'First look', one.subagent_id, 'All is well.');
  await soon(async () => expect(await works()).toEqual([two.subagent_id]));
  await ok(worker.request('POST', `/subagents/${one.subagent_id}/message`, { text: 'Once more.' }));
  await soon(async () => expect(await core().is_running(one.conversation_id)).toBe(true));
  await report(one.conversation_id, 'Still well.');
  await heard('Still well.');

  // Risk: the answer to a card wakes it after its report, and nobody sees it or hears of its work.
  await soon(async () => expect(await works()).toEqual([two.subagent_id]));
  await core().send(one.conversation_id, text_message_content('The User allowed it.'), {
    sender_label: 'Connections',
    mode: PromptDeliveryMode.steer,
  });
  await soon(async () => expect(await works()).toHaveLength(2));
  await report(one.conversation_id, 'Done after the answer.');
  await heard('Done after the answer.');

  // A question names the sub-agent in the chat of the agent that asked.
  // Risk: a home with hundreds of old sub-agents freezes, because each look goes through them all.
  await soon(async () => expect(await works()).toEqual([two.subagent_id]));
  const looks = vi.spyOn(core(), 'is_running');
  const child = world.child(two.conversation_id);
  await child.emit(
    new PermissionAskRaised({
      ask: new BackendPermissionAsk({
        ask_id: 'ask-1',
        title: 'Run a command',
        detail: 'npm test',
        options: [
          { option_id: 'yes', label: 'Yes', option_kind: 'allow_once' },
          { option_id: 'no', label: 'No', option_kind: 'reject_once' },
        ],
      } as never),
    }),
  );
  const card = await soon(() => {
    const [card] = cards(world);
    expect(card).toBeDefined();
    return card!;
  });
  const looked_at = looks.mock.calls.map(([conversation_id]) => conversation_id);
  looks.mockRestore();
  expect(looked_at).toContain(two.conversation_id);
  expect(looked_at).not.toContain(one.conversation_id);
  expect(card.words).toMatchObject({ title: 'Run a command', detail: 'npm test' });
  expect(card.words.line).toMatch(/^The sub-agent “.*Second look” asks\./);
  await ok(
    world.owner.request('POST', `/connections/cards/${card.card_id}/answer`, { answer: 'once' }),
  );
  await soon(async () =>
    expect((await child.inspect()).calls).toContainEqual(
      expect.objectContaining({
        command: 'answer_permission_ask',
        arguments: expect.objectContaining({ ask_id: 'ask-1', option_id: 'yes' }),
      }),
    ),
  );

  // Start a fourth while three work, then resume one that already reported.
  await start('Third');
  await start('Fourth');
  await start('Another look');
  await soon(async () => expect(await works()).toHaveLength(4));
  await ok(worker.request('POST', `/subagents/${one.subagent_id}/message`, { text: 'Again.' }));
  await soon(async () => expect(await works()).toHaveLength(5));

  // A stop of the agent that asked ends them all, and so does the end of its Ticket.
  // Their open cards end too, because a late answer would start them again.
  const sign_in = await ok(
    two.agent.request('POST', '/connections/sign-in-requests', {
      service: 'github',
      reason: 'To read an issue.',
    }),
  );
  const running = async () =>
    (await Promise.all(all().map((s) => core().is_running(s.conversation_id)))).filter(Boolean);
  await core().interrupt(asker);
  await soon(async () => expect(await running()).toEqual([]));
  expect(await works()).toEqual([]);
  await soon(() =>
    expect(cards(world).find(({ card_id }) => card_id === sign_in.card_id)?.state).toBe('canceled'),
  );

  // The access of agents changes during the work. This program takes a change only at its start, so
  // the sub-agent stops, and its agent can let it go on under the new access.
  world.fix_access_at_start();
  const fifth = await start('Fifth');
  await ok(world.owner.request('PUT', '/agent-access', { programs: { codex: 'approve_for_me' } }));
  await heard('Fifth', 'the access of agents changed');
  await soon(async () => expect(await running()).toEqual([]));
  // A program that cannot ask is not a way around the questions of the agent that asked.
  expect(
    (
      await worker.request('POST', '/subagents', {
        program: 'pi_coding_agent',
        account_id: 'pi_coding_agent',
        title: 'x',
        task: 'x',
      })
    ).body.error.message,
  ).toContain('You ask the User first');
  await ok(worker.request('POST', `/subagents/${fifth.subagent_id}/message`, { text: 'Go on.' }));
  await soon(async () => expect(await running()).toHaveLength(1));

  // Risk: the card stands in the chat of the agent that asked, and says for ever that the result
  // waits. The result goes to the sub-agent, after its turn or after a restart.
  world.stop_steering();
  const queued_result = async () => {
    const { card_id } = await ok(
      fifth.agent.request('POST', '/connections/sign-in-requests', {
        service: 'github',
        reason: 'To read an issue.',
      }),
    );
    const route = `/connections/cards/${card_id}/answer`;
    await ok(world.owner.request('POST', route, { answer: 'decline' }));
    const status = () => cards(world).find((shown) => shown.card_id === card_id)?.delivery?.status;
    expect(status()).toBe('queued');
    return status;
  };
  const live = await queued_result();
  await report(fifth.conversation_id, 'It waits.');
  await soon(() => expect(live()).toBe('started'));
  const over_a_restart = await queued_result();
  await world.restart();
  await soon(() => expect(over_a_restart()).toBe('started'));
  expect(
    world
      .services()
      .database.read((sql) =>
        sql.all('SELECT payload FROM conversation_events WHERE payload LIKE \'%"uncertain"%\''),
      ),
  ).toEqual([]);

  // A restart of the home loses it here, and the agent that asked hears of it.
  await world.restart();
  await heard('Fifth', 'was lost');
  expect(await works()).toEqual([]);

  // The list stays short.
  world.services().database.write((tx) => {
    for (let old = 0; old < 12; old++)
      tx.run('INSERT INTO agents(agent_key,conversation_id) VALUES(?,?)', [
        subagent_key(asker, `subagent_${String(old).padStart(8, '0')}`),
        `conv_old_${old}`,
      ]);
  });
  const listed = await ok(worker.request('GET', '/subagents'));
  expect(listed.subagents).toHaveLength(10);
  expect(listed.older_left_out).toBe(all().length - 10);

  // The end of the Ticket ends its sub-agents, and their identity goes.
  await ok(world.owner.delete(ticket));
  await soon(() => expect(all()).toEqual([]));
  expect(await core().is_running(fifth.conversation_id)).toBe(false);
}
