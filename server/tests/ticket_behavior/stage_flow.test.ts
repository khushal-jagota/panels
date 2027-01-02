import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, vi } from 'vitest';
import { readable_decision } from '../../ios_compatibility/agent_reviewers.ts';
import type { ConnectionCardRowBody } from '../../shared/conversationView.ts';
import { check_subagents } from './subagents.ts';
import { open_world, type World } from './driver.ts';

const disk = vi.hoisted(() => ({ full: false }));
vi.mock('node:fs/promises', async (original) => {
  const files = await original<typeof import('node:fs/promises')>();
  return {
    ...files,
    statfs: async (path: string) =>
      disk.full ? { bavail: 0, bsize: 4096 } : await files.statfs(path),
  };
});

const connection_cards = (world: World): ConnectionCardRowBody[] =>
  world
    .services()
    .database.read((sql) =>
      sql
        .all<{ body: string }>('SELECT body FROM connection_cards ORDER BY created_at,rowid')
        .map(({ body }) => JSON.parse(body) as ConnectionCardRowBody),
    );

test('the Chief hears an early review move before the current stage auto-approves', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_implementation', holder: 'chief' });
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, how: 'turn', kind: 'step_opener', stage: 'needs_what_changes' },
  ]);
  const owner = { kind: 'owner', id: 'owner' };
  expect(
    (await world.owner.edit(ticket, { stage_reviewers: { needs_what_changes: owner } })).status,
  ).toBe(200);
  expect(
    (await world.owner.edit(ticket, { stage_reviewers: { needs_what_changes: null } })).status,
  ).toBe(200);
  await world.settle();
  expect(world.take()).toEqual([]);
  expect(
    (await world.owner.edit(ticket, { ceiling_holder: { kind: 'owner', id: 'owner' } })).status,
  ).toBe(200);
  await world.settle();
  expect(world.take()).toMatchObject([
    {
      to: 'chief',
      kind: 'notice',
      text: expect.stringContaining(
        `User took over the Implementation review of Ticket \`${ticket}\` (Behavior Ticket). You no longer decide whether to approve this stage.`,
      ),
    },
  ]);
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_implementation',
    field_values: { what_changes: 'What changes.' },
    pending_proposal: null,
  });
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, how: 'turn', kind: 'step_opener', stage: 'needs_implementation' },
  ]);
});

test('a proposal at the ceiling parks and its holder hears of it once', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const question = 'Does the change cover the Brief?';
  const ticket = await world.create({
    stage_review_questions: { needs_what_changes: [question] },
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  await world.settle();
  expect(JSON.stringify(world.take())).not.toContain(question);
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_what_changes',
    ticket_status: 'awaiting_approval',
    needs: 'agent_approval',
    pending_proposal: { field: 'what_changes', body: 'What changes.' },
    workflow: { worker_profile_id: 'panels-worker-coding' },
    review_choices: [
      { stage: 'needs_what_changes', scope: false, approve: false },
      { stage: 'needs_implementation', scope: true, approve: true },
      { stage: 'needs_consequences', scope: true, approve: true },
      { stage: 'done', scope: true, approve: true },
    ],
  });
  const notices = world.take();
  expect(notices).toMatchObject([{ to: `manager:${manager}`, kind: 'notice' }]);
  expect(notices[0]!.text).toContain(`Ticket \`${ticket}\` (Behavior Ticket) filed a proposal`);
  expect(notices[0]!.text).toContain('  Review questions\n  1. ' + question);
  expect((await world.worker(ticket).edit(ticket, { recap: 'Waiting.' })).status).toBe(200);
  await world.settle();
  expect(world.take()).toEqual([]);
});

test('proposals parked together reach their holder as one notice, and none repeats', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const options = {
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  } as const;
  const tickets = [
    await world.create(options),
    await world.create(options),
    await world.create(options),
  ];
  await world.settle();
  world.take();
  for (const ticket of tickets) await world.work(ticket);
  await world.settle();
  const notices = world.take();
  expect(notices).toMatchObject([{ to: `manager:${manager}`, kind: 'notice' }]);
  for (const ticket of tickets) expect(notices[0]!.text).toContain(`Ticket \`${ticket}\``);
  await world.end_supervisor_turn({ manager }).catch(() => {});
  await world.settle();
  expect(world.take()).toEqual([]);
});

test('a notice whose start is refused waits, then reaches its holder once', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const parked = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  await world.settle();
  world.take();
  await world.work(parked);
  // Without its program, the Manager needs a start for the notice.
  await world.restart();
  const starting = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: 'owner',
  });
  const refused_before = world.refused_notice_starts();
  await world.settle();
  expect(world.refused_notice_starts()).toBeGreaterThan(refused_before);
  expect(world.take()).toMatchObject([
    { to: `ticket:${starting}`, kind: 'step_opener' },
    { to: `manager:${manager}`, kind: 'notice', ticket: parked },
  ]);
});

test('a proposal parked for the owner reaches the review list and no agent', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  world.take();
  await world.work(ticket, 'What changes.');
  await world.settle();
  expect(world.take()).toEqual([]);
  expect(await world.ticket(ticket)).toMatchObject({ needs: 'owner_approval' });
  const review = await world.review();
  expect(review.cards.map((card: any) => card.ticket_id ?? card.id)).toContain(ticket);
  // The owner's review is attention: it rises once, an unrelated edit does not raise it again,
  // and the decision ends it.
  expect(world.attention(ticket)).toEqual({
    on: ['awaiting_approval'],
    raised: { awaiting_approval: 1 },
  });
  expect((await world.worker(ticket).edit(ticket, { recap: 'Waiting.' })).status).toBe(200);
  expect(world.attention(ticket).raised).toEqual({ awaiting_approval: 1 });
  expect((await world.owner.approve(ticket, { ceiling: 'none' })).status).toBe(200);
  expect(world.attention(ticket).on).toEqual([]);
});

test('an approval opens the next step with the decision in one prompt (#23)', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  world.take();
  const approved = await world.manager(manager).approve(ticket, {
    ceiling: 'needs_implementation',
    holder: { manager },
    note: 'Keep it small.',
  });
  expect(approved.status).toBe(200);
  await world.settle();
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({
    to: `ticket:${ticket}`,
    how: 'turn',
    kind: 'step_opener',
    stage: 'needs_implementation',
  });
  expect(opener!.text).toContain('Manager Behavior Manager approved the What Changes proposal');
  expect(opener!.text).toContain('Keep it small.');
});

test('a send back returns the Ticket to the same step with the full long note, also after a conversation reset', async () => {
  const world = await open_world();
  await each_round_keeps_its_text_files_and_note(world);
  world.take();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  await world.work(ticket, 'First try.');
  await world.settle();
  world.take();
  const guidance = 'Redo it with more detail. 🧭\n'.repeat(1000);
  expect((await world.owner.send_back(ticket, guidance)).status).toBe(200);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_what_changes_2',
    pending_proposal: null,
    ticket_status: 'agent_owned',
  });
  const [opener, ...rest] = world.take();
  expect(rest).toEqual([]);
  expect(opener).toMatchObject({ kind: 'step_opener', stage: 'needs_what_changes_2' });
  expect(opener!.text).toContain(guidance);

  // A send back with a note needs no Worker conversation: the note goes with the next opener,
  // and that opener starts the conversation through the normal start path.
  await world.work(ticket, 'Second try.');
  await world.settle();
  world.take();
  expect((await world.owner.reset_conversation(ticket)).status).toBe(200);
  expect((await world.ticket(ticket)).conversation_id).toBeNull();
  expect((await world.owner.send_back(ticket, 'Start from the note.')).status).toBe(200);
  await world.settle();
  const after_reset = world.take();
  expect(after_reset, 'after a conversation reset').toMatchObject([
    { how: 'turn', kind: 'step_opener', stage: 'needs_what_changes_3' },
  ]);
  expect(after_reset[0]!.text).toContain('Start from the note.');
  expect((await world.ticket(ticket)).conversation_id).not.toBeNull();
});

test('an edit of a settled field changes the value and starts no work', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_implementation', holder: 'owner' });
  await world.settle();
  await world.work(ticket, 'What changes.');
  await world.settle();
  await world.work(ticket, 'Implementation.');
  await world.settle();
  world.take();
  const edited = await world.owner.edit(ticket, {
    field_values: { what_changes: 'Edited.' },
    replaced_field_values: { what_changes: 'What changes.' },
  });
  expect(edited.status, JSON.stringify(edited.body)).toBe(200);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_implementation',
    field_values: { what_changes: 'Edited.' },
    pending_proposal: { field: 'implementation' },
  });
  expect(world.take()).toEqual([]);
});

test('a holder move hands the parked proposal to the new holder', async () => {
  const world = await open_world();
  const manager = await world.create_manager('Procurement');
  await world.owner.message('chief', 'Start the Chief conversation.');
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: 'owner',
  });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  world.take();
  const note = 'Does the change cover the Brief?';
  const to_manager = { ceiling_holder: { kind: 'manager', id: manager }, review_note: note };
  const moved = await world.owner.edit(ticket, to_manager);
  expect(moved.status).toBe(200);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    needs: 'agent_approval',
    ceiling_holder: { kind: 'manager', id: manager },
  });
  const [notice, ...more] = world.take();
  expect(more).toEqual([]);
  expect(notice).toMatchObject({ to: `manager:${manager}`, kind: 'notice', ticket });
  expect(notice!.text).toContain('User moved the review of Behavior Ticket to you.');
  expect(notice!.text).toContain('filed a proposal for');
  const question = `Review questions\n  1. ${note} (from the User)`;
  expect(notice!.text).toContain(question);
  // The Manager's own send-back keeps the review, and the User's note with it.
  expect((await world.manager(manager).send_back(ticket, 'Smaller, please.')).status).toBe(200);
  await world.settle();
  expect(JSON.stringify(world.take())).not.toContain(note);
  await world.work(ticket);
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `manager:${manager}`, kind: 'notice', text: expect.stringContaining(question) },
  ]);
  // The User and the Reviewer read the note. The Worker's own credential does not get it.
  expect((await world.manager(manager).show(ticket)).body).toMatchObject({ review_note: note });
  const own = await world.worker(ticket).show(ticket);
  expect(own).toMatchObject({ status: 200, body: { id: ticket, review_note: null } });
  expect(JSON.stringify(own.body)).not.toContain(note);
  expect(
    (await world.owner.edit(ticket, { ceiling_holder: { kind: 'owner', id: 'owner' } })).status,
  ).toBe(200);
  await world.settle();
  expect(world.take()).toMatchObject([
    {
      to: `manager:${manager}`,
      kind: 'notice',
      text: expect.stringContaining(
        `User took over the What Changes 2 review of Ticket \`${ticket}\` (Behavior Ticket). You no longer decide whether to approve this stage.`,
      ),
    },
  ]);
  const review = await world.review();
  expect(JSON.stringify(review.cards)).toContain(ticket);

  const handed = await world.chief().edit(ticket, {
    ceiling_holder: { kind: 'manager', id: manager },
  });
  expect(handed.status).toBe(200);
  await world.settle();
  expect(world.take()).toMatchObject([
    {
      to: `manager:${manager}`,
      kind: 'notice',
      text: expect.stringContaining('The Boss moved the review of Behavior Ticket to you.'),
    },
  ]);
  expect(await world.owner_messages(ticket)).toEqual([]);

  // A send-back by the User takes the review, so it ends the note.
  await world.owner.edit(ticket, { ceiling_holder: { kind: 'owner', id: 'owner' } });
  await world.owner.edit(ticket, to_manager);
  expect(await world.ticket(ticket)).toMatchObject({ review_note: note });
  expect((await world.owner.send_back(ticket, 'Smaller, please.')).status).toBe(200);
  expect(await world.ticket(ticket)).toMatchObject({
    ceiling_holder: { kind: 'owner', id: 'owner' },
    review_note: null,
  });
});

test(
  'an agent reviews each round in its own conversation, and a sub-agent works in its own',
  { timeout: 60_000 },
  async () => {
    const world = await open_world();
    const manager = await world.create_manager();
    const agent = { kind: 'agent', id: 'codex/gpt-5.5/high' };
    // A Worker can explicitly send another Worker's Brief to an agent.
    const parent = await world.create({ supervisor: { manager }, ceiling: 'needs_what_changes' });
    await world.settle();
    world.take();
    const child = await world.worker(parent).request('POST', '/tickets', {
      title: 'Independent check',
      worker_type: 'coding',
      brief: 'Check the figures.',
      ceiling_holder: agent,
    });
    expect(child.body).toMatchObject({ id: expect.any(String) });
    await world.end_turn(parent);
    await world.settle({ busy_supervisors: true });
    const check = await world.ticket(child.body.id);

    const brief = child.body.id + '/needs_brief/' + agent.id;
    expect(world.take()).toContainEqual(
      expect.objectContaining({
        to: 'reviewer:' + brief,
        text: expect.stringContaining('Check the figures.'),
      }),
    );
    const decision = await world
      .reviewer(brief)
      .request('POST', '/tickets/' + child.body.id + '/decision-operations/check-brief', {
        decision: 'approve',
        field: 'brief',
        proposal_id: check.pending_proposal.proposal_id,
      });
    expect(decision.body.receipt.error).toBeFalsy();
    expect((await world.ticket(child.body.id)).stage).toBe('needs_what_changes');
    await world.settle();
    world.take();
    const ticket = await world.create({ supervisor: { manager }, ceiling: 'needs_what_changes' });
    for (const program of ['codex_cloud', 'claude_cloud']) {
      const reviewer = { kind: 'agent', id: program + '/model/' };
      const refused = { error: { message: expect.stringContaining('only run Workers') } };
      expect(
        (
          await world.owner.edit(ticket, {
            stage_reviewers: { needs_what_changes: reviewer },
          })
        ).body,
      ).toMatchObject(refused);
      const schedule = await world.manager(manager).request('POST', '/schedules/daily', {
        ticket: {
          title: 'Daily',
          brief: 'Count.',
          worker_type: 'coding',
          ceiling: 'needs_what_changes',
          ceiling_holder: reviewer,
        },
        zone: 'UTC',
        times: ['10:00'],
        daily: true,
      });
      expect(schedule.body).toMatchObject(refused);
    }
    const note = 'Check it on a phone.';
    const chosen = await world.owner.edit(ticket, {
      stage_reviewers: { needs_what_changes: agent },
      review_note: note,
    });
    expect(chosen.status).toBe(200);
    await world.settle();
    expect(world.take().at(-1)!.text).toContain(`staff send-message --manager ${manager}`);
    expect((await world.worker(ticket).propose(ticket, 'First.')).status).toBe(200);
    await world.end_turn(ticket);
    await world.settle({ busy_supervisors: true });
    const first = `${ticket}/needs_what_changes/${agent.id}`;
    const [asked, ...more] = world.take();
    expect(more).toEqual([]);
    expect(asked).toMatchObject({ to: `reviewer:${first}`, how: 'turn' });
    expect(asked!.text).toContain('First.');
    expect(asked!.text).toContain(note);

    expect((await world.reviewer(first).edit(ticket, { title: 'Mine' })).status).toBe(400);
    const sent_back = await world.reviewer(first).send_back(ticket, 'Too big.');
    expect(sent_back.status).toBe(200);
    const next_reviewer = (kind: 'ios' | 'browser') =>
      readable_decision({ kind, device_id: 'phone', version: '1' }, sent_back.body).receipt
        .transition.ceiling_holder;
    expect(next_reviewer('browser')).toEqual(agent);
    // The released iPhone app refuses the whole receipt if it names an agent.
    expect(next_reviewer('ios')).toEqual({ kind: 'owner', id: 'owner' });
    await world.settle();
    expect(world.take()).toMatchObject([
      { to: `ticket:${ticket}`, text: expect.stringContaining('GPT 5.5 sent back') },
    ]);

    await world.work(ticket, 'Second.');
    // The next agent ends its turn without a decision, so the Manager gets the review.
    await world.settle();
    const second = `${ticket}/needs_what_changes_2/${agent.id}`;
    expect(world.take()).toMatchObject([
      { to: `reviewer:${second}`, how: 'turn', text: expect.stringContaining('Second.') },
      {
        to: `manager:${manager}`,
        text: expect.stringContaining('ended its turn without a decision'),
      },
    ]);
    const { review_conversations, ...shown } = await world.ticket(ticket);
    expect(shown.ceiling_holder).toEqual({ kind: 'manager', id: manager });
    expect(shown.approval_labels.what_changes).toBe('Sent back by GPT 5.5');
    expect(new Set(review_conversations.map((review: any) => review.conversation_id)).size).toBe(2);
    expect((await world.reviewer(second).approve(ticket)).body.error.code).toBe('agent_forbidden');
    await a_review_that_an_agent_cannot_finish(world, manager);
    await two_decisions_and_a_backlog(world);

    await check_subagents(world, connection_cards);
  },
);

/** A proposal that waits for an agent which did not start yet. */
async function waits_for_agent(world: World, supervisor: 'chief' | { manager: string }) {
  const ticket = await world.create({ supervisor, ceiling: 'needs_what_changes' });
  const note = { review_note: 'Check it on a phone.\nThen on a Mac.' };
  const id = 'codex/gpt-5.5/high';
  const chosen = await world.owner.edit(ticket, {
    stage_reviewers: { needs_what_changes: { kind: 'agent', id } },
    ...note,
  });
  expect(chosen.status).toBe(200);
  await world.settle({ busy_supervisors: true });
  await world.work(ticket);
  world.take();
  return { ticket, reviewer: `${ticket}/needs_what_changes/${id}` };
}

async function a_review_that_an_agent_cannot_finish(world: World, manager: string) {
  const { ticket, reviewer } = await waits_for_agent(world, { manager });
  // Older machine code would start the agent as the Worker, so the review waits for its update.
  world.machine_starts_reviewers(false);
  for (let hour = 0; hour < 3; hour++) {
    await world.settle({ busy_supervisors: true });
    world.advance(3600);
  }
  expect(world.take()).toEqual([]);
  world.machine_starts_reviewers(true);
  await world.settle({ busy_supervisors: true });
  expect(world.take()).toMatchObject([{ to: `reviewer:${reviewer}` }]);

  const pass_on = (next: object) =>
    world.reviewer(reviewer).edit(ticket, { stage_reviewers: { needs_what_changes: next } });
  const other_agent = await pass_on({ kind: 'agent', id: 'codex/gpt-5.5/low' });
  expect(other_agent.body.error.message).toContain('only to the User or to the Manager');
  // The Manager gets the reason and what the User asked.
  await world.end_reviewer_turn(reviewer, 'failed');
  await world.settle({ busy_supervisors: true });
  const [notice, ...more] = world.take();
  expect(more).toEqual([]);
  expect(notice!.to).toBe(`manager:${manager}`);
  expect(notice!.text).toContain('GPT 5.5 did not finish this review. Its turn failed');
  expect(notice!.text).toContain('From the User: Check it on a phone.');
  expect(notice!.text).toContain('From the User: Then on a Mac.');

  const broken = await waits_for_agent(world, { manager });
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const repair = world.break_starts('disk full');
  for (let failed = 0; failed < 5; failed++) {
    expect((await world.ticket(broken.ticket)).ceiling_holder.kind).toBe('agent');
    await expect(world.settle({ busy_supervisors: true })).rejects.toThrow('disk full');
    world.advance(60);
  }
  repair();
  errors.mockRestore();
  await world.settle({ busy_supervisors: true });
  expect(world.take()).toMatchObject([
    { to: `manager:${manager}`, text: expect.stringContaining('It could not start. disk full') },
  ]);
}

async function two_decisions_and_a_backlog(world: World) {
  const { ticket, reviewer } = await waits_for_agent(world, 'chief');
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  world.advance(3600);
  await world.settle({ busy_supervisors: true });
  expect(world.take()).toEqual([]);
  expect((await world.owner.resume(ticket)).status).toBe(200);
  await world.settle({ busy_supervisors: true });
  expect(world.take()).toMatchObject([{ to: `reviewer:${reviewer}` }]);

  // The User and the agent decide in the same moment. One decision counts, whoever is first.
  await one_of_two_decisions(world, { ticket, reviewer }, 'owner');
  const next = await waits_for_agent(world, 'chief');
  await world.settle({ busy_supervisors: true });
  world.take();
  await one_of_two_decisions(world, next, 'agent');
}

async function one_of_two_decisions(
  world: World,
  { ticket, reviewer }: { ticket: string; reviewer: string },
  first: 'owner' | 'agent',
) {
  const approve = () => world.owner.approve(ticket);
  const send_back = () => world.reviewer(reviewer).send_back(ticket, 'Too big.');
  const [approved, sent_back] =
    first === 'owner'
      ? await Promise.all([approve(), send_back()])
      : (await Promise.all([send_back(), approve()])).reverse();
  expect([approved!.status === 200, sent_back!.status === 200].sort()).toEqual([false, true]);
  await world.settle({ busy_supervisors: true });
  expect(world.take()).toMatchObject([{ to: `ticket:${ticket}`, kind: 'step_opener' }]);
  const agent_won = sent_back!.status === 200;
  expect((await world.ticket(ticket)).stage).toBe(
    agent_won ? 'needs_what_changes_2' : 'needs_implementation',
  );
  // The agent that lost stops. The one that won ends its own turn.
  expect(await world.reviewer_turn_running(reviewer)).toBe(agent_won);
}

test('a Ticket move with a parked proposal returns it to the owner (#3)', async () => {
  const world = await open_world();
  const first = await world.create_manager('First Manager');
  const second = await world.create_manager('Second Manager');
  await world.owner.message('chief', 'Start the Chief conversation.');
  const ticket = await world.create({
    supervisor: { manager: first },
    ceiling: 'needs_what_changes',
    holder: { manager: first },
  });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  world.take();
  expect(world.attention(ticket).on).toEqual([]);
  for (const actor of [world.manager(second), world.worker(ticket)]) {
    expect((await actor.approve(ticket)).body.error.code).toBe('agent_forbidden');
    expect(
      (await actor.edit(ticket, { stage_reviewers: { needs_implementation: null } })).body.error
        .code,
    ).toBe('agent_forbidden');
  }
  expect(
    (await world.manager(first).edit(ticket, { stage_reviewers: { needs_implementation: null } }))
      .status,
  ).toBe(200);
  expect((await world.manager(first).move(ticket, { manager: second })).status).toBe(200);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    manager: { kind: 'manager', id: second },
    stage_reviewers: {
      needs_what_changes: { kind: 'owner', id: 'owner' },
      needs_implementation: null,
      needs_consequences: { kind: 'owner', id: 'owner' },
    },
    ceiling_holder: { kind: 'owner', id: 'owner' },
    needs: 'owner_approval',
  });
  expect(world.attention(ticket)).toEqual({
    on: ['awaiting_approval'],
    raised: { awaiting_approval: 1 },
  });
  const notices = world.take();
  expect(notices).toMatchObject([
    {
      to: 'manager:' + second,
      kind: 'notice',
      ticket,
      text: expect.stringContaining(
        `Manager First Manager moved Ticket \`${ticket}\` (Behavior Ticket) to you from Manager First Manager.`,
      ),
    },
  ]);
  await world.settle();
  expect(world.take()).toEqual([]);
  expect(JSON.stringify((await world.review()).cards)).toContain(ticket);
  expect((await world.manager(first).approve(ticket)).body.error.code).toBe('agent_forbidden');
  expect((await world.manager(second).approve(ticket)).status).toBe(200);
});

// Only `apply()` moves these revisions now. A missed move leaves an open workspace showing the
// Ticket as it was until the browser reloads.
test('an open workspace sees a Ticket edit and a blocker change at once', async () => {
  const world = await open_world();
  const ticket = await world.create({ title: 'Blocked' });
  const blocker = await world.create({ title: 'Blocker' });
  await world.settle();
  const moves = async (change: () => Promise<{ status: number }>) => {
    const before = await world.workspace_revision(ticket);
    expect((await change()).status).toBe(200);
    expect(await world.workspace_revision(ticket)).not.toBe(before);
  };
  await moves(() => world.owner.edit(ticket, { title: 'Blocked, renamed' }));
  await moves(() => world.owner.block(ticket, blocker));
  await moves(() => world.owner.edit(blocker, { title: 'Blocker, renamed' }));
  await moves(() => world.owner.unblock(ticket, blocker));
});

// The Worker's guide is sent once, so a change that no message carries never reaches the Worker.
test('a Worker hears once of changed stages, with the next message of anyone, and never in a command', async () => {
  const world = await open_world();
  await the_names_of_the_first_round_still_work(world);
  world.take();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_implementation',
    holder: 'owner',
  });
  await world.settle();
  const [first] = world.take().filter(({ to }) => to === `ticket:${ticket}`);
  expect(first!.text).toContain(`staff send-message --manager ${manager}`);
  expect(first!.text).not.toContain('[Stages changed]');
  const change = async (body: Record<string, unknown>) => {
    const answer = await world.manager(manager).edit(ticket, body);
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    return answer.body.stage_change_receipt as string;
  };
  const said = async (text: string) => {
    expect((await world.owner.message({ ticket }, text)).status).toBeLessThan(300);
    await world.settle();
    return world
      .take()
      .filter(({ to }) => to === `ticket:${ticket}`)
      .map((delivery) => delivery.text)
      .join('\n');
  };
  const security = {
    before: 'needs_consequences',
    label: 'Security check',
    instructions: 'Look for secrets.',
    review_questions: ['Private question?'],
  };
  expect(await change({ add_stages: [security] })).toContain(
    'Added: Security check (needs_security_check). worker (display name Worker owned). Reviewer: Manager Behavior Manager.',
  );
  expect(world.take()).toEqual([]);
  // A change that is taken back needs no note. A review question is not for the Worker.
  await change({ remove_stages: ['needs_security_check'] });
  await world.end_turn(ticket);
  expect(await said('Hello.')).not.toContain('[Stages changed]');
  await change({ add_stages: [security] });
  await change({
    add_stages: [{ before: 'done', label: 'Release note', instructions: 'Write it.' }],
    remove_stages: ['needs_consequences'],
  });
  await world.end_turn(ticket);
  expect(await said('/compact')).toBe('/compact');
  await world.end_turn(ticket);
  // Two changes make one note, after the message that brings it.
  const told = await said('Which stages come next?');
  expect(told).toMatch(/Which stages come next\?(.|\n)*\[Stages changed\]/);
  expect(told.match(/\[Stages changed\]/g)).toHaveLength(1);
  expect(told).toContain(
    'Now: Brief → [What Changes] → Implementation → Security check → Release note → Done',
  );
  expect(told).toContain('Removed: Consequences (needs_consequences).');
  expect(told).toContain('Look for secrets.');
  expect(told).not.toContain('Private question?');
  await world.end_turn(ticket);
  expect(await said('Thanks.')).not.toContain('[Stages changed]');
  // A new current stage comes with its own text. The stage before it is not told again.
  await change({ add_stages: [{ ...security, before: 'needs_implementation', label: 'Sketch' }] });
  await world.work(ticket, 'What changes.');
  await world.settle();
  const [opener] = world.take().filter(({ kind }) => kind === 'step_opener');
  expect(opener).toMatchObject({ stage: 'needs_sketch' });
  expect(opener!.text).toContain('→ [Sketch] → Implementation');
  const own = await world.worker(ticket).edit(ticket, { add_stages: [security] });
  expect(own.body.error.code).toBe('agent_forbidden');
  // A new conversation starts with the guide of today, so it gets no note.
  await change({ remove_stages: ['needs_release_note'] });
  expect((await world.owner.reset_conversation(ticket)).status).toBeLessThan(300);
  const again = await said('Continue.');
  expect(again).toContain('Stage: `needs_sketch`');
  expect(again).not.toContain('Stage: `needs_release_note`');
  expect(again).not.toContain('[Stages changed]');
});

const OWNER = { kind: 'owner', id: 'owner' };
function write(world: World, ticket: string, path: string, content: string) {
  const file = world.ticket_file(ticket, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}
/** The file behind the first link of a text. */
function linked(world: World, ticket: string, text: string): string {
  const [, stored_id, name] = /\/filed\/([^/]+)\/([^)]+)\)/.exec(text)!;
  return readFileSync(
    world.ticket_file(ticket, `../../proposal-files/${ticket}/${stored_id}/${name}`),
    'utf8',
  );
}

/** What each filed proposal in the Worker's chat opens. */
async function chat_lines(world: World, ticket: string) {
  const { conversation_id } = await world.ticket(ticket);
  const { body } = await world.owner.request(
    'GET',
    `/conversation/conversations/${conversation_id}/history?limit=100`,
  );
  const filed = body.events.filter((e: { kind: string }) => e.kind === 'proposal_filed');
  return Promise.all(
    filed.map(async ({ sequence }: { sequence: number }) => {
      const line = await world.owner.request(
        'GET',
        `/tickets/${ticket}/workspace/filed-proposals/${conversation_id}/${sequence}`,
      );
      expect(line.status).toBe(200);
      return line.body;
    }),
  );
}

// Risk: a later round changes what an old round shows, or a file that cannot be copied holds the
// Ticket. Gap: no other test sends back a proposal that links to a file, or the same stage 3 times.
async function each_round_keeps_its_text_files_and_note(world: World) {
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  // Each way to link to one file. The second is the address of its preview page.
  const links = [
    './artifacts/plan.md',
    `/#/preview?source=ticket&ticket=${ticket}&path=artifacts%2Fplan.md`,
  ];
  const text = (round: number) =>
    `Round ${round}. [The plan](${links[round - 1] ?? 'artifacts/plan.md'})`;
  for (const [index, note] of ['First note.', 'Second note.', null].entries()) {
    write(world, ticket, 'artifacts/plan.md', `Plan ${index + 1}`);
    await world.work(ticket, text(index + 1) + (index === 1 ? ' [Gone](artifacts/gone.md)' : ''));
    await world.settle();
    disk.full = index === 2;
    expect((await world.owner.send_back(ticket, note)).status).toBe(200);
    await world.settle();
    disk.full = false;
    expect((await world.ticket(ticket)).stage).toBe(`needs_what_changes_${index + 2}`);
  }
  // The Worker files round 4 two times before a decision, with the same words.
  write(world, ticket, 'artifacts/plan.md', 'Plan 4, first try');
  expect((await world.worker(ticket).propose(ticket, text(4))).status).toBe(200);
  write(world, ticket, 'artifacts/plan.md', 'Plan 4');
  await world.work(ticket, text(4));
  await world.settle();
  const waiting = (await world.owner.workspace(ticket)).body.pending_proposal;
  expect((await chat_lines(world, ticket)).map((line) => line.proposal_id)).toEqual([
    ...[null, null, null, null],
    waiting.proposal_id,
  ]);
  expect((await world.owner.approve(ticket)).status).toBe(200);
  await world.settle();

  const after = await world.ticket(ticket);
  expect(after.stage).toBe('needs_implementation');
  expect(after.workflow.fields.map((f: { label: string }) => f.label).slice(0, 6)).toEqual([
    'Brief',
    'What Changes',
    'What Changes 2',
    'What Changes 3',
    'What Changes 4',
    'Implementation',
  ]);
  const { field_values: texts, field_approvals: decided } = after;
  expect(linked(world, ticket, texts.what_changes)).toBe('Plan 1');
  expect(linked(world, ticket, texts.what_changes_2)).toBe('Plan 2');
  expect(texts.what_changes_2).toContain(`[Gone](/files/tickets/${ticket}/artifacts/gone.md)`);
  expect(decided.what_changes_2).toMatchObject({
    display_label: 'Sent back by User',
    sent_back: { files_without_copy: ['artifacts/gone.md'] },
  });
  // A full disk loses the copy and not the send back.
  expect(texts.what_changes_3).toBe(
    text(3).replace('(artifacts/', `(/files/tickets/${ticket}/artifacts/`),
  );
  expect(decided.what_changes_3.sent_back.files_without_copy).toEqual(['artifacts/plan.md']);
  expect(decided.what_changes_4).toMatchObject({ display_label: 'Approved by User' });

  // Each line in the chat opens the file of its own filing, or has no link.
  const lines = await chat_lines(world, ticket);
  const [first, second, third, replaced, newest] = lines.map((line) => line.value as string);
  expect(linked(world, ticket, first!)).toBe('Plan 1');
  expect(linked(world, ticket, second!)).toBe('Plan 2');
  expect(second).toMatch(/ Gone$/);
  expect([third, replaced]).toEqual(['Round 3. The plan', 'Round 4. The plan']);
  expect(newest).toBe(`Round 4. [The plan](/files/tickets/${ticket}/artifacts/plan.md)`);
  expect(lines.map((line) => line.files_without_copy)).toEqual([
    [],
    ['artifacts/gone.md'],
    ['artifacts/plan.md'],
    ['artifacts/plan.md'],
    [],
  ]);

  const refused = await world.owner.edit(ticket, {
    field_values: { what_changes: 'New.' },
    replaced_field_values: { what_changes: texts.what_changes },
  });
  expect(refused.body.error.message).toContain('was sent back, so its text stays');
  const { body } = await world.owner.workspace(ticket);
  expect(body.sent_back_notes).toEqual({
    what_changes: 'First note.',
    what_changes_2: 'Second note.',
  });
}

// Risk: a page or an agent that still names the first round changes the wrong stage, or is refused.
// Gap: other tests edit the plan only before a send back.
async function the_names_of_the_first_round_still_work(world: World) {
  const manager = await world.create_manager('Procurement');
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_what_changes',
    holder: { manager },
  });
  await world.settle();
  await world.work(ticket);
  await world.settle();
  const reviewer = { kind: 'manager', id: manager };
  expect((await world.manager(manager).send_back(ticket, 'Again.')).status).toBe(200);
  await world.settle();
  const plan = async () => (await world.ticket(ticket)).stage_reviewers;
  const before = await plan();
  expect(before).toMatchObject({ needs_what_changes_2: reviewer });
  expect(before).not.toHaveProperty('needs_what_changes');

  // The review shortcut and one Reviewer, by the name in the Worker's guide.
  const edit = async (body: Record<string, unknown>) => {
    const response = await world.owner.edit(ticket, body);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
  };
  await edit({ stage_reviewers: { needs_what_changes: OWNER } });
  expect(await plan()).toEqual({ ...before, needs_what_changes_2: OWNER });
  await edit({ ceiling: 'needs_what_changes', ceiling_holder: reviewer });
  expect(await plan()).toMatchObject({ needs_what_changes_2: reviewer });

  await edit({
    add_stages: [{ before: 'needs_implementation', label: 'Security', instructions: 'Check it.' }],
  });
  expect(
    (await world.ticket(ticket)).workflow.stages.map((s: { id: string }) => s.id).slice(0, 5),
  ).toEqual([
    'needs_brief',
    'needs_what_changes',
    'needs_what_changes_2',
    'needs_security',
    'needs_implementation',
  ]);
  // The new stage can be sent back too, and the first stage keeps its place.
  await world.work(ticket);
  await world.settle();
  expect(
    (
      await world
        .manager(manager)
        .approve(ticket, { ceiling: 'needs_security', holder: { manager } })
    ).status,
  ).toBe(200);
  await world.settle();
  const wrong = await world
    .worker(ticket)
    .propose(ticket, 'Late.', { stage: 'needs_what_changes' });
  expect(wrong.status).toBe(400);
  await world.work(ticket);
  await world.settle();
  expect((await world.manager(manager).send_back(ticket, null)).status).toBe(200);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ stage: 'needs_security_2' });
}
