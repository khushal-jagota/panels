import { expect, test } from 'vitest';
import { account_limit_message } from '../../conversation/logic/account_limit.ts';
import { open_world, type World } from './driver.ts';

async function working_ticket(world: World, model?: string) {
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
    model,
  });
  await world.settle();
  expect(world.take().filter((delivery) => delivery.to !== `manager:${manager}`)).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener' },
  ]);
  return { manager, ticket };
}

// Risk: the limit is lost between the tool and the people who must act on it.
/** A used-up allowance is named on the Ticket and in the alert to its Manager. */
async function check_limit_is_named(world: World): Promise<void> {
  const reset = new Date(Date.now() + 86_400_000);
  reset.setUTCHours(14, 5, 0, 0);
  const day = `${reset.getUTCDate()} ${reset.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })}`;
  const text = `Codex is at its usage limit. It resets on ${day} at 14:05 UTC.`;
  const { manager, ticket } = await working_ticket(world);
  await world.reach_limit(ticket, { resets_at: reset.toISOString(), this_model_only: false });
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    needs: 'errored',
    worker_error_reason: `the turn failed: ${text}`,
  });
  const deliveries = world.take();
  expect(deliveries).toMatchObject([{ to: `manager:${manager}`, kind: 'notice', ticket }]);
  expect(deliveries[0]!.text).toContain(text);
  expect(deliveries[0]!.text).not.toContain('own words');
  expect(
    account_limit_message('Codex', { resets_at: null, this_model_only: true }, new Date()),
  ).toBe('Codex is at its usage limit for this model.');
}

test('a step goes on when its tool drops the model, and a turn that fails for good errors it', async () => {
  const world = await open_world();
  const { manager, ticket } = await working_ticket(world, 'south-2-3');
  const working = { ticket_status: 'agent_owned', needs: 'working', agent_state: 'working' };
  await world.refuse_model(ticket, ['south-2-3', 'south-2-9']);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject(working);
  // Only the Worker hears of it. Nothing told its Manager or the owner's devices of an error.
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, text: expect.stringContaining('You now run on') },
  ]);
  expect(world.attention(ticket)).toEqual({ on: [], raised: {} });
  // Without a sign-in of the home, the step waits for the turn that comes after a new one.
  await world.miss_sign_in(ticket);
  await world.settle();
  // A person sees that it stopped. Its Manager cannot help, so nothing tells the Manager.
  expect(await world.ticket(ticket)).toMatchObject({
    ticket_status: 'agent_owned',
    needs: 'errored',
  });
  expect(world.take()).toEqual([]);
  await world.owner.message({ ticket }, 'go on');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject(working);
  world.take();
  // The step follows the new turn, so the same answer without a newer model ends it.
  await world.refuse_model(ticket, ['south-2-3', 'south-2-9']);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'errored', agent_state: 'errored' });
  const [notice, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(notice).toMatchObject({ to: `manager:${manager}`, kind: 'notice', ticket });
  expect(notice!.text).toContain('failed');
  await check_limit_is_named(world);
});

test('a failed turn alerts the Chief that supervises the Ticket (incident #11)', async () => {
  // Risk: a failed turn on an owner-held Ticket alerts nobody.
  const world = await open_world();
  const ticket = await world.create({ supervisor: 'chief', ceiling: 'needs_what_changes' });
  await world.settle();
  world.take();
  await world.end_turn(ticket, 'failed');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'errored' });
  expect(world.take()).toMatchObject([{ to: 'chief', kind: 'notice', ticket }]);
});

test('restart Worker after a failed turn starts one fresh step (incidents #14, #26, #37)', async () => {
  const world = await open_world();
  const { ticket } = await working_ticket(world);
  const before = (await world.ticket(ticket)).conversation_id;
  await world.end_turn(ticket, 'failed');
  await world.settle();
  world.take();
  const restarted = await world.owner.restart_worker(ticket);
  expect(restarted.status).toBe(200);
  expect(restarted.body).toMatchObject({ ticket_id: ticket, step_queued: true });
  await world.settle();
  const after = await world.ticket(ticket);
  expect(after).toMatchObject({ needs: 'working', agent_state: 'working' });
  expect(after.conversation_id).not.toBe(before);
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_what_changes' },
  ]);
});

test('restart Worker after a send back starts one fresh step (incident #26)', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  expect((await world.owner.send_back(ticket, 'Smaller, please.')).status).toBe(200);
  await world.settle();
  world.take();
  const restarted = await world.owner.restart_worker(ticket);
  expect(restarted.status, JSON.stringify(restarted.body)).toBe(200);
  await world.settle();
  expect(restarted.body).toMatchObject({ revision_restarted_in_fresh_conversation: false });
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_what_changes_2' },
  ]);
});

test('a turn that ends after Done leaves the Ticket Done (incident #27)', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_consequences' });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  await world.work(ticket);
  await world.settle();
  expect((await world.worker(ticket).propose(ticket, 'Consequences.')).status).toBe(200);
  await world.settle();
  expect((await world.owner.approve(ticket)).status).toBe(200);
  await world.settle();
  world.take();
  expect(await world.turn_running(ticket)).toBe(false);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'done',
    needs: 'done',
    ticket_status: 'empty',
  });
  expect(world.take()).toEqual([]);
});

test('a turn that ends without a proposal waits silently until a message (#29, #33, #34)', async () => {
  const world = await open_world();
  const { ticket } = await working_ticket(world);
  await world.end_turn(ticket);
  await world.settle();
  world.advance(3600);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    ticket_status: 'agent_owned',
    needs: 'working',
    agent_state: 'idle',
  });
  expect(world.take()).toEqual([]);
  expect((await world.owner.message({ ticket }, 'Go.')).body).toMatchObject({ fate: 'started' });
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, how: 'turn', kind: 'message', text: 'Go.' },
  ]);
});

test('a deploy during a step sends the Worker one resume step opener (incident #8)', async () => {
  const world = await open_world();
  const { ticket } = await working_ticket(world);
  await world.restart({ deploy: true });
  await world.settle();
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({ to: `ticket:${ticket}`, how: 'turn', kind: 'step_opener' });
  expect(opener!.text).toContain('Your last turn on this step was cut off');
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'working', agent_state: 'working' });
  await world.work(ticket);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ pending_proposal: { field: 'what_changes' } });
});

test('a server restart during a step resumes the Worker (incident #31)', async () => {
  // Risk: the step stays out with no turn running, and nobody hears of it.
  const world = await open_world();
  const { ticket } = await working_ticket(world);
  await world.restart();
  await world.settle();
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({ to: `ticket:${ticket}`, how: 'turn', kind: 'step_opener' });
  expect(opener!.text).toContain(
    'Your last turn on this step was cut off: Regular Staff restarted while the turn ran. Check',
  );
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'working', agent_state: 'working' });
});

test('a step cut off three times in a row errors once and tells its Manager', async () => {
  const world = await open_world();
  const { manager, ticket } = await working_ticket(world);
  for (const resume of [1, 2]) {
    await world.restart();
    await world.settle();
    expect(world.take(), `resume ${resume}`).toMatchObject([
      { to: `ticket:${ticket}`, kind: 'step_opener' },
    ]);
  }
  await world.restart();
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'errored', agent_state: 'errored' });
  const [notice, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(notice).toMatchObject({ to: `manager:${manager}`, kind: 'notice', ticket });
  expect(notice!.text).toContain(
    'the step was cut off 3 times in a row, the last time because Regular Staff restarted while the turn ran',
  );
  await world.restart();
  await world.settle();
  expect(world.take()).toEqual([]);
}, 20_000);

test('no step starts while the machine is away, and one starts when it returns', async () => {
  const world = await open_world();
  world.machine_offline();
  const ticket = await world.create({ ceiling: 'needs_what_changes' });
  await world.settle();
  expect(world.take()).toEqual([]);
  world.machine_online();
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_what_changes' },
  ]);
});
