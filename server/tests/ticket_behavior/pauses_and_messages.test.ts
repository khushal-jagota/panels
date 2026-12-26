import { expect, test } from 'vitest';
import { open_world, type World } from './driver.ts';

async function finish(world: World, ticket: string): Promise<void> {
  for (let step = 0; step < 6; step++) {
    await world.settle();
    const detail = await world.ticket(ticket);
    if (detail.stage === 'done') return;
    if (detail.pending_proposal) {
      const approved = await world.owner.approve(ticket, { ceiling: 'none' });
      expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    } else await world.work(ticket, `Work for ${detail.stage}.`);
  }
  throw new Error(`${ticket} did not reach Done`);
}

test('a Ticket created behind a blocker parks its Brief, and starts once unblocked and approved', async () => {
  const world = await open_world();
  const blocker = await world.create({ ceiling: 'needs_consequences' });
  const blocked = await world.create({ blocked_by: [blocker] });
  await world.settle();
  expect(world.take().map((delivery) => delivery.to)).toEqual([`ticket:${blocker}`]);
  expect(await world.ticket(blocked)).toMatchObject({ blocked: true, needs: 'blocked' });
  expect(world.attention(blocked).on).toEqual([]);
  await finish(world, blocker);
  await world.settle();
  expect(await world.ticket(blocked)).toMatchObject({
    blocked: false,
    stage: 'needs_brief',
    needs: 'owner_approval',
    pending_proposal: { field: 'brief' },
  });
  expect(world.attention(blocked)).toEqual({
    on: ['awaiting_approval'],
    raised: { awaiting_approval: 1 },
  });
  expect(world.take().filter((delivery) => delivery.to === `ticket:${blocked}`)).toEqual([]);
  expect((await world.owner.approve(blocked, { ceiling: 'none' })).status).toBe(200);
  await world.settle();
  expect(world.take()).toMatchObject([{ kind: 'step_opener', stage: 'needs_what_changes' }]);
});

test('a block stops new steps, an unblock opens the next step, and only a confirmed delete releases its dependents', async () => {
  const world = await open_world();
  const blocker = await world.create();
  const ticket = await world.create({ ceiling: 'needs_implementation' });
  await world.settle();
  world.take();
  expect((await world.owner.block(ticket, blocker)).status).toBe(200);
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_implementation',
    blocked: true,
  });
  expect(world.take()).toEqual([]);
  expect((await world.owner.unblock(ticket, blocker)).status).toBe(200);
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_implementation' },
  ]);

  // The new step is live. Neither a stale list of dependents nor a Worker
  // acting on its own Ticket can authorize a destructive stop.
  const before = await world.owner.preview_delete(ticket);
  expect(before.body).toMatchObject({ stop_required: true, blocks: [] });
  expect((await world.owner.block(blocker, ticket)).status).toBe(200);
  expect((await world.owner.delete(ticket, before.body.confirmation)).status).toBe(409);
  const updated = await world.owner.preview_delete(ticket);
  expect(updated.body.blocks).toMatchObject([{ id: blocker }]);
  const refused = await world.worker(ticket).delete(ticket, updated.body.confirmation);
  expect(refused.body.error.code).toBe('agent_forbidden');
  expect(await world.turn_running(ticket)).toBe(true);
  // A confirmed delete goes ahead while the Worker is in a turn, and stops that turn.
  const { conversation_id } = await world.ticket(ticket);
  const removed = await world.owner.delete(ticket, updated.body.confirmation);
  expect(removed.status, JSON.stringify(removed.body)).toBe(200);
  expect(await world.conversation_running(conversation_id)).toBe(false);
  expect((await world.owner.preview_delete(ticket)).status).toBe(404);
  expect(await world.ticket(blocker)).toMatchObject({ blocked: false });
});

test('backlog stops new steps and quiets a parked owner review, and resume brings both back', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_implementation' });
  const parked = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  await world.work(parked, 'What changes.');
  await world.settle();
  expect(world.attention(parked).on).toEqual(['awaiting_approval']);
  world.take();
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  expect((await world.owner.backlog(parked)).status).toBe(200);
  expect(world.attention(parked).on).toEqual([]);
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_implementation',
    is_backlogged: true,
    needs: 'backlog',
  });
  expect(world.take()).toEqual([]);
  expect((await world.owner.resume(ticket)).status).toBe(200);
  expect((await world.owner.resume(parked)).status).toBe(200);
  expect(world.attention(parked)).toEqual({
    on: ['awaiting_approval'],
    raised: { awaiting_approval: 2 },
  });
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_implementation' },
  ]);
});

test('the final approval tells the Chief once and starts no further Worker turn (#23)', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_consequences' });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  await world.work(ticket);
  await world.settle();
  await world.work(ticket, 'Consequences.');
  await world.settle();
  world.take();
  expect((await world.owner.approve(ticket)).status).toBe(200);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'done',
    needs: 'done',
    field_values: { consequences: 'Consequences.' },
  });
  const notices = world.take();
  expect(notices).toMatchObject([{ to: 'chief', kind: 'notice', ticket }]);
  expect(notices[0]!.text).toContain(
    `Ticket \`${ticket}\` (Behavior Ticket) reached Done. User approved. Consequences.`,
  );
  expect((await world.owner.edit(ticket, { title: 'Finished Ticket' })).status).toBe(200);
  await world.settle();
  expect(world.take()).toEqual([]);
});

test('a user-owned stage opens once per entry, and again after a send back', async () => {
  const world = await open_world();
  const ticket = await world.create({ worker_type: 'exploration' });
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_brief',
    pending_proposal: { field: 'brief' },
  });
  expect(world.take()).toEqual([]);
  expect((await world.owner.approve(ticket, { ceiling: 'none' })).status).toBe(200);
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_understanding' },
  ]);
  await world.settle();
  expect(world.take()).toEqual([]);
  await world.work(ticket, 'Understanding.');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    pending_proposal: { field: 'understanding' },
  });
  expect((await world.owner.send_back(ticket, 'Not yet.')).status).toBe(200);
  await world.settle();
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({ kind: 'step_opener', stage: 'needs_understanding_2' });
  expect(opener!.text).toContain('Not yet.');
});

test('a direct message reaches a blocked Ticket and opens no step', async () => {
  const world = await open_world();
  const blocker = await world.create();
  const blocked = await world.create({ blocked_by: [blocker] });
  await world.settle();
  world.take();
  const sent = await world.owner.message({ ticket: blocked }, 'Go.');
  expect(sent.body).toMatchObject({ fate: 'started' });
  await world.settle();
  const [message, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(message).toMatchObject({ to: `ticket:${blocked}`, how: 'turn', kind: 'message' });
  expect(message!.text.endsWith('Go.')).toBe(true);
  await world.end_turn(blocked);
  await world.settle();
  expect(await world.ticket(blocked)).toMatchObject({ blocked: true, stage: 'needs_brief' });
  expect(world.take()).toEqual([]);
});

test('a direct message reaches a Done Ticket and leaves it Done', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_consequences' });
  await finish(world, ticket);
  world.take();
  const sent = await world.owner.message({ ticket }, 'One more thing.');
  expect(sent.body).toMatchObject({ fate: 'started' });
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, how: 'turn', kind: 'message', text: 'One more thing.' },
  ]);
  await world.end_turn(ticket);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ stage: 'done', needs: 'done' });
  expect(world.take()).toEqual([]);
});

test('only a supervisor can reach a backlogged Ticket', async () => {
  // The sender hears the refusal instead of `accepted`, so the message is not dropped unseen.
  const world = await open_world();
  const manager = await world.create_manager();
  const other = await world.create_manager('Other');
  const ticket = await world.create({ supervisor: { manager } });
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  await world.settle();
  world.take();
  expect(await world.manager(other).send_message({ ticket }, 'Status?')).toMatchObject({
    status: 400,
    body: { error: { detail: { ticket_id: ticket, reason: 'ticket_is_backlogged' } } },
  });
  await world.settle();
  expect(world.take()).toEqual([]);
  expect((await world.manager(manager).send_message({ ticket }, 'Status?')).status).toBe(200);
  await world.settle();
  expect(world.take()).toMatchObject([{ to: 'ticket:' + ticket, kind: 'message' }]);
});

test('an accepted message that a backlog drops before delivery tells its sender once', async () => {
  // The sender heard `accepted`, so it hears of the later drop through a notice.
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({ ceiling: 'needs_what_changes' });
  world.stop_steering();
  await world.settle();
  expect(await world.turn_running(ticket)).toBe(true);
  world.take();
  expect(
    (await world.manager(manager).send_message({ ticket }, '😀'.repeat(161))).body,
  ).toMatchObject({
    fate: 'accepted',
  });
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  await world.end_turn(ticket);
  await world.settle();
  const [notice, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(notice).toMatchObject({ to: `manager:${manager}`, kind: 'notice', ticket });
  expect(notice!.text).toContain(
    `Your message to Ticket \`${ticket}\` (Behavior Ticket) was not delivered: the Ticket is in the backlog. It began: "${'😀'.repeat(159)}…"`,
  );
  await world.settle();
  expect(world.take()).toEqual([]);
});

test("a Worker's message that the backend refuses tells that Worker", async () => {
  const world = await open_world();
  const sender = await world.create({ title: 'Sender', ceiling: 'needs_what_changes' });
  const recipient = await world.create({ title: 'Recipient', ceiling: 'needs_what_changes' });
  await world.settle();
  await world.end_turn(sender);
  await world.end_turn(recipient);
  await world.settle();
  world.take();
  await world.refuse_next_prompt(recipient);
  expect(
    (await world.worker(sender).send_message({ ticket: recipient }, 'Can you share the file?'))
      .body,
  ).toMatchObject({ fate: 'accepted' });
  await world.settle();
  const [notice, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(notice).toMatchObject({ to: `ticket:${sender}`, how: 'turn', kind: 'notice' });
  expect(notice!.text).toContain(
    `Your message to Ticket \`${recipient}\` (Recipient) was not delivered:`,
  );
  expect(notice!.text).toContain('It began: "Can you share the file?"');
  await world.end_turn(sender);
  await world.settle();
  expect(world.take()).toEqual([]);
});

// Distinct risk: a Worker that an archive stops loses its step, its proposal or its question, or
// still asks for a person. A backlog does not stop a turn, and a delete does not bring one back.
test('an archive stops the Workers of a Manager where they are, and a restore brings them back', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const options = {
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: 'owner',
  } as const;
  const busy = await world.create({ ...options, title: 'Busy' });
  const asks = await world.create({ ...options, title: 'Asks' });
  const waits = await world.create({ ...options, title: 'Waits' });
  const outside = await world.create({ title: 'Outside', blocked_by: [busy] });
  await world.settle();
  await world.work(waits, 'What changes.');
  await world.ask_questions(asks);
  await world.settle();
  const own = [busy, asks, waits];
  const alerts = () => own.map((ticket) => world.attention(ticket));
  const before = alerts();
  expect(before[1]!.on).not.toEqual([]);
  expect(before[2]!.on).toEqual(['awaiting_approval']);
  const shown = async () => {
    const { list, sidebar } = await world.open_work();
    const review = JSON.stringify(await world.review());
    return own.map((id) => [list.includes(id), sidebar.includes(id), review.includes(id)]);
  };
  expect(await shown()).toEqual([
    [true, true, false],
    [true, true, true],
    [true, true, true],
  ]);
  const chats = await Promise.all(own.map(async (id) => (await world.ticket(id)).conversation_id));
  world.take();

  // More rounds than the resumes in a row that a step can take: an archive is no fault of it.
  for (let round = 0; round < 5; round++) {
    expect((await world.archive_manager(manager)).status).toBe(200);
    await world.settle();
    expect(world.take()).toEqual([]);
    for (const id of own) expect(await world.turn_running(id)).toBe(false);
    expect(await shown()).toEqual(own.map(() => [false, false, false]));
    expect(alerts().map(({ on }) => on)).toEqual([[], [], []]);
    expect((await world.owner.approve(waits)).body.error.message).toContain('is archived');
    expect((await world.owner.message({ ticket: busy }, 'Go on.')).status).toBe(400);
    expect(await world.ticket(waits)).toMatchObject({
      manager_id: manager,
      pending_proposal: { field: 'what_changes' },
    });
    expect(await world.ticket(outside)).toMatchObject({
      blocked: true,
      blocker_summary: { blocked_by: [{ ticket_id: busy, archived: true }] },
    });

    expect((await world.restore_manager(manager)).status).toBe(200);
    await world.settle();
    const resumed = world.take().filter(({ to }) => own.some((id) => to === `ticket:${id}`));
    expect(resumed.map(({ to }) => to).sort()).toEqual(
      [busy, asks].map((id) => `ticket:${id}`).sort(),
    );
    expect(resumed[0]!.text).toContain('its Manager was archived');
  }
  expect(
    await Promise.all(own.map(async (id) => (await world.ticket(id)).conversation_id)),
  ).toEqual(chats);
  // The proposal waits again, without a second alert for it.
  expect(world.attention(waits)).toEqual(before[2]);
  expect((await world.owner.approve(waits, { ceiling: 'none' })).status).toBe(200);

  // What a person wrote to a busy agent waits through the archive and a server restart.
  world.stop_steering();
  expect((await world.owner.message({ manager }, 'Hold this turn open.')).status).toBe(200);
  for (const to of [{ ticket: busy }, { manager }])
    expect((await world.owner.message(to, 'Also check the tap.')).body.fate).toBe('queued');
  world.take();
  const waiting = () =>
    world.take().flatMap(({ to, text }) => (text.includes('Also check the tap.') ? [to] : []));
  expect((await world.archive_manager(manager)).status).toBe(200);
  await world.settle();
  expect(world.messages_to_deliver()).toBe(0);
  await world.restart();
  await world.settle();
  expect(waiting()).toEqual([]);
  expect((await world.restore_manager(manager)).status).toBe(200);
  await world.settle();
  await world.end_turn(busy);
  await world.settle();
  expect(waiting().sort()).toEqual([`manager:${manager}`, `ticket:${busy}`]);
  await world.work(busy, 'What changes.');
  expect(await world.ticket(busy)).toMatchObject({ pending_proposal: { field: 'what_changes' } });
}, 60_000);
