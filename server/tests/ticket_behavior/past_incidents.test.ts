import { DISCUSSION_RULE } from '../../tickets/logic/discussion.ts';
import { expect, test, vi } from 'vitest';
import { open_world, type Actor } from './driver.ts';

test('#7: a review notice that waited behind a busy Manager is dropped once resolved', async () => {
  const world = await open_world();
  world.stop_steering();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  await world.settle({ busy_supervisors: true });
  await world.work(ticket);
  await world.settle({ busy_supervisors: true });
  world.take();
  expect((await world.owner.approve(ticket, { ceiling: 'none' })).status).toBe(200);
  await world.settle({ busy_supervisors: true });
  world.take();
  await world.end_supervisor_turn({ manager });
  await world.settle();
  expect(world.take().filter((delivery) => delivery.to === `manager:${manager}`)).toEqual([]);
});

test('#18: a Manager send-back reaches the running Worker before a replacement can file', async () => {
  const world = await open_world();
  const manager = await world.create_manager('Fixture Manager');
  const ticket = await world.create({
    ceiling: 'needs_what_changes',
    supervisor: { manager },
    holder: { manager },
  });
  await world.settle();
  expect((await world.worker(ticket).propose(ticket, 'First.')).status).toBe(200);
  const first = (await world.ticket(ticket)).pending_proposal.proposal_id;
  const message = 'Change the direction.\n\nKeep this second line.';
  const picture = await world.upload_picture(manager, ticket, 'direction.png');
  expect((await world.manager(manager).send_back(ticket, message, [picture.piece])).status).toBe(
    200,
  );
  expect((await world.manager(manager).message({ ticket }, 'A separate message.')).status).toBe(
    200,
  );
  expect((await world.worker(ticket).propose(ticket, 'Before delivery.')).status).toBe(400);
  const hold = await world.hold_next_steer(ticket);
  const delivery = world.settle();
  try {
    await Promise.race([
      hold.entered(),
      delivery.then(() => {
        throw new Error('The active Worker received no steer');
      }),
    ]);
    expect(await hold.prompt_content()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ file_name: 'direction.png', media_type: 'image/png' }),
      ]),
    );
    expect(await world.show_decision(ticket)).toMatchObject({
      actor: { kind: 'manager', id: manager },
      proposal_id: first,
      message,
      attachment_count: 1,
      delivery: 'sending',
    });
    expect((await world.worker(ticket).propose(ticket, 'Receipt still pending.')).status).toBe(400);
    expect((await world.ticket(ticket)).pending_proposal).toBeNull();
  } finally {
    await hold.release();
    await delivery;
  }
  const received = () => world.deliveries.filter((item) => item.text.includes(message));
  expect(received()).toMatchObject([{ to: `ticket:${ticket}`, how: 'steer' }]);
  expect(received()[0]!.text).toContain(
    `Manager Fixture Manager sent back the What Changes proposal #${first}`,
  );
  expect(await world.turn_running(ticket)).toBe(true);

  const discussion = (text: string) => {
    expect(text).toContain('do not propose');
    expect(text).toContain('staff send-message --owner');
    expect(text).toContain('Waiting for the User to reply about');
    expect(text).toContain('make ordinary edits and file without asking');
    expect(text).not.toContain('take the next step and propose');
  };
  discussion(received()[0]!.text);
  await world.compact(ticket);
  await world.settle();
  expect(
    world.deliveries.some(
      (item) =>
        item.text.includes('Your context was compacted') && item.text.includes('show --decision'),
    ),
  ).toBe(true);
  expect(await world.decision_line(ticket)).toBe(
    `Manager Fixture Manager sent back the What Changes proposal #${first}, with a note. Read it: staff ticket show --decision`,
  );
  discussion(
    world.deliveries.find((item) => item.text.includes('Your context was compacted'))!.text,
  );
  const old = (await world.ticket(ticket)).conversation_id;
  expect((await world.owner.restart_worker(ticket)).status).toBe(200);
  await world.settle();
  expect((await world.ticket(ticket)).conversation_id).not.toBe(old);
  await picture.check(old);
  await picture.check((await world.ticket(ticket)).conversation_id);
  // Nothing proves that the old Worker read the note, so it travels again.
  expect(await world.show_decision(ticket)).toMatchObject({ message, delivery: 'read' });
  expect(received()).toMatchObject([{ how: 'steer' }, { how: 'turn' }]);
  expect((await world.worker(ticket).propose(ticket, 'Second.')).status).toBe(200);
  await world.end_turn(ticket);
  const second = (await world.ticket(ticket)).pending_proposal.proposal_id;
  expect((await world.owner.send_back(ticket, 'Use the revised wording.')).status).toBe(200);
  await world.settle();
  expect(await world.show_decision(ticket)).toMatchObject({
    actor: { kind: 'owner' },
    proposal_id: second,
    message: 'Use the revised wording.',
    delivery: 'read',
  });
  expect(
    world.deliveries.filter((item) => item.text.includes('Use the revised wording.')),
  ).toMatchObject([{ to: `ticket:${ticket}`, how: 'turn' }]);
  discussion(received()[1]!.text);
  discussion(world.deliveries.find((item) => item.text.includes('Use the revised wording.'))!.text);
  expect(received()).toHaveLength(2);
});

// The User approves while the agent files. The agent program takes the note at once, but the agent
// reads it only when its command ends. A decision that names a replaced proposal is refused
// already (decide.test.ts).
test('a proposal and a decision with a note at the same moment: only one that knows the note counts', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  const file = async (...args: [string, Parameters<Actor['propose']>[2]?]) => {
    const { status, body } = await world.worker(ticket).propose(ticket, ...args);
    return status === 200 ? 'filed' : (body.error.message as string);
  };
  const approve = async (note: string) => {
    const { proposal_id } = (await world.ticket(ticket)).pending_proposal;
    expect((await world.owner.approve(ticket, { note })).status).toBe(200);
    return proposal_id as number;
  };
  expect(await file('First.')).toBe('filed');
  const note = 'Crew, but more subtle.\nKeep the names.';
  const number = await approve(note);
  const read_it =
    `The User approved the What Changes proposal #${number} with a note, and this proposal does not name it. ` +
    'Read the note:\n  Crew, but more subtle.\n  Keep the names.\n';
  const name_it = `${DISCUSSION_RULE} When filing, use --read-note ${number}.`;

  // Before the message goes: a proposal for the old Stage, for the new one, and from an old CLI.
  expect(await file('Old Stage.', { stage: 'what_changes' })).toBe(
    `Not filed. The Ticket is at Stage needs_implementation, not what_changes. ${read_it}${name_it}`,
  );
  expect(await file('Too soon.')).toBe(`Not filed. ${read_it}${name_it}`);
  expect(await world.worker_cli(ticket, ['ticket', 'propose', '--message', 'Too soon.'])).toEqual({
    exit_code: 1,
    stdout: '',
    stderr: `error: Not filed. ${read_it}${name_it}\n`,
  });
  expect(await file('Old CLI.', { older_cli: true })).toBe(
    `Not filed. ${read_it}End your turn. The message with this note then starts the next one.`,
  );

  // The agent program has the message. The agent has not read it.
  const hold = await world.hold_next_steer(ticket);
  const delivery = world.settle();
  await Promise.race([
    hold.entered(),
    delivery.then(() => {
      throw new Error('The running turn received no steer');
    }),
  ]);
  expect(await file('Still on its way.')).toContain(name_it);
  await hold.release();
  await delivery;
  const brought = (text: string) => world.deliveries.filter((item) => item.text.includes(text));
  expect(brought(note)).toMatchObject([{ how: 'steer', stage: 'needs_implementation' }]);
  expect(brought(note)[0]!.text).toContain(
    `This note came during your turn. Name it when you file: --read-note ${number}.`,
  );
  expect(await file('Taken, not read.')).toBe(`Not filed. ${read_it}${name_it}`);
  expect(await file('Another number.', { read_note: number + 1 })).toContain(name_it);
  expect(await file('Named.', { read_note: number })).toBe('filed');

  // An old CLI cannot name the note, and nothing starts its step again after this turn.
  await approve('Second note.');
  await world.settle();
  expect(brought('Second note.')).toMatchObject([{ how: 'steer' }]);
  expect(await file('Old CLI, delivered.', { older_cli: true })).toBe('filed');
  await world.end_turn(ticket);

  // A note that starts a turn is read, and so is one whose turn completed.
  expect((await world.owner.send_back(ticket, 'Third note.')).status).toBe(200);
  await world.settle();
  expect(brought('Third note.')).toMatchObject([{ how: 'turn' }]);
  expect(await file('Started by the note.')).toBe('filed');
  expect((await world.owner.send_back(ticket, 'Fourth note.')).status).toBe(200);
  await world.settle();
  expect(await file('Not named.')).toContain('Fourth note.');
  await world.end_turn(ticket);
  expect((await world.owner.message({ ticket }, 'Go on.')).status).toBe(200);
  expect(await file('Read in the turn before.')).toBe('filed');
  await world.settle();
  for (const text of [note, 'Second note.', 'Third note.', 'Fourth note.'])
    expect(brought(text)).toHaveLength(1);
});

test('an agent that takes no steer reads a waiting note in the refusal, and its message never follows', async () => {
  const world = await open_world();
  world.stop_steering();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  const propose = (read_note?: number) =>
    world.worker(ticket).propose(ticket, 'Work.', { read_note });
  expect((await propose()).status).toBe(200);
  world.take();
  const { owner } = world;
  for (const [note, decide] of [
    ['Approval note.', (message: string) => owner.approve(ticket, { note: message })],
    ['Send-back note.', (message: string) => owner.send_back(ticket, message)],
  ] as const) {
    expect((await decide(note)).status).toBe(200);
    await world.settle();
    expect(await world.show_decision(ticket)).toMatchObject({ message: note, delivery: 'waiting' });
    const refused = await propose();
    expect(refused).toMatchObject({ status: 400 });
    expect(refused.body.error.message).toContain(`:\n  ${note}\n`);
    const number = /--read-note (\d+)\.$/.exec(refused.body.error.message)![1];
    expect((await propose(Number(number))).status).toBe(200);
  }
  const { proposal_id } = (await world.ticket(ticket)).pending_proposal;
  expect((await owner.approve(ticket)).status).toBe(200);
  expect(await world.decision_line(ticket)).toBe(
    `User approved the Implementation 2 proposal #${proposal_id}, without a note.`,
  );
  expect((await propose()).status).toBe(200);
  await world.end_turn(ticket);
  await world.settle();
  expect(world.take()).toEqual([]);
});

test('a stop retried after the next step began leaves that step running (found by this suite)', async () => {
  // No incident number. A send back without a note stops the turn, and its opener does not wait
  // for that stop: the conversation holds it until the turn ends. If the stop fails and is retried after the old
  // turn ended on its own, the running turn is the new step's. A stop names its own turn, so the
  // retry leaves that one running.
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  world.stop_steering();
  await world.settle();
  expect((await world.worker(ticket).propose(ticket, 'First.')).status).toBe(200);
  await world.settle();
  world.take();
  world.interrupts_fail(true);
  expect((await world.owner.send_back(ticket, null)).status).toBe(200);
  await world.settle();
  expect(world.take()).toEqual([]);
  // The old turn ends on its own, and the conversation starts the held opener before the
  // mover's next pass retries the stop.
  await world.end_turn(ticket);
  await vi.waitFor(async () => expect(await world.turn_running(ticket)).toBe(true));
  await world.settle();
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({ how: 'turn', kind: 'step_opener', stage: 'needs_what_changes_2' });
  world.interrupts_fail(false);
  await world.settle();
  expect(await world.turn_running(ticket)).toBe(true);
});

test('a second send back stops its own turn while an older stop still waits (found by this suite)', async () => {
  // No incident number. An older attempt's stop row once stood for every later one. The second
  // send back then wrote no stop, and its opener waited behind a turn that nothing stopped.
  // The stage is Paired: its attempt waits while the turn runs, and keeps no turn number.
  const world = await open_world();
  const ticket = await world.create({
    worker_type: 'exploration',
    ceiling: 'needs_understanding',
    holder: 'owner',
  });
  world.stop_steering();
  await world.settle();
  expect((await world.worker(ticket).propose(ticket, 'First.')).status).toBe(200);
  await world.settle();
  world.interrupts_fail(true);
  expect((await world.owner.send_back(ticket, null)).status).toBe(200);
  await world.settle();
  await world.end_turn(ticket);
  await vi.waitFor(async () => expect(await world.turn_running(ticket)).toBe(true));
  await world.settle();
  expect((await world.worker(ticket).propose(ticket, 'Second.')).status).toBe(200);
  await world.settle();
  world.take();
  expect((await world.owner.send_back(ticket, null)).status).toBe(200);
  await world.settle();
  world.interrupts_fail(false);
  await world.settle();
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({
    how: 'turn',
    kind: 'step_opener',
    stage: 'needs_understanding_3',
  });
});

test('#28: a step queued behind a running turn opens the stage the Ticket is at', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_implementation' });
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  expect((await world.owner.message({ ticket }, 'Look around.')).body).toMatchObject({
    fate: 'started',
  });
  expect((await world.owner.resume(ticket)).status).toBe(200);
  await world.settle();
  world.take();
  expect((await world.worker(ticket).propose(ticket, 'What changes.')).status).toBe(200);
  await world.end_turn(ticket);
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_implementation' },
  ]);
});

test('#30: a Manager message to a blocked Worker reaches it, and a refile does not notify twice', async () => {
  // A block stops new work, not a message sent on purpose.
  const world = await open_world();
  const manager = await world.create_manager();
  const blocker = await world.create();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  await world.settle();
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect((await world.owner.block(ticket, blocker)).status).toBe(200);
  world.take();
  expect((await world.manager(manager).send_message({ ticket }, 'Status?')).body).toMatchObject({
    fate: 'accepted',
  });
  await world.settle();
  expect(world.take()).toMatchObject([
    {
      to: `ticket:${ticket}`,
      how: 'turn',
      kind: 'message',
      text: expect.stringContaining('Status?'),
    },
  ]);
  expect((await world.worker(ticket).propose(ticket, 'What changes, again.')).status).toBe(200);
  await world.end_turn(ticket);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    needs: 'blocked',
    pending_proposal: { proposal_id: 2, body: 'What changes, again.' },
  });
  expect(world.take()).toEqual([]);
});

test('#36: a resume opener the backend refuses errors the Ticket and tells its Manager', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  await world.settle();
  world.take();
  await world.refuse_next_prompt(ticket);
  await world.restart({ deploy: true });
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'errored', agent_state: 'errored' });
  const [notice, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(notice).toMatchObject({ to: `manager:${manager}`, kind: 'notice', ticket });
  expect(notice!.text).toContain('the resume opener was refused');
  // The step never arrived, so another message does not hide that.
  await world.owner.message({ ticket }, 'go on');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'errored', agent_state: 'working' });
}, 10_000);
