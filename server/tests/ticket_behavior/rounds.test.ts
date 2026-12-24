import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { expect, test, vi } from 'vitest';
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

// Risk: a later round changes what an old round shows, or a file that cannot be copied holds the
// Ticket. Gap: no other test sends back a proposal that links to a file, or the same stage 3 times.
test('each round that was sent back keeps its text, its files and its note, and the last one counts', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_what_changes', holder: 'owner' });
  await world.settle();
  const text = (round: number) => `Round ${round}. [The plan](artifacts/plan.md)`;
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
  write(world, ticket, 'artifacts/plan.md', 'Plan 4');
  await world.work(ticket, text(4));
  await world.settle();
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
  expect(texts.what_changes_2).toContain('[Gone](artifacts/gone.md)');
  expect(decided.what_changes_2).toMatchObject({
    display_label: 'Sent back by User',
    sent_back: { files_without_copy: ['artifacts/gone.md'] },
  });
  // A full disk loses the copy and not the send back.
  expect(texts.what_changes_3).toBe(text(3));
  expect(decided.what_changes_3.sent_back.files_without_copy).toEqual(['artifacts/plan.md']);
  expect(decided.what_changes_4).toMatchObject({ display_label: 'Approved by User' });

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
});

// Risk: a page or an agent that still names the first round changes the wrong stage, or is refused.
// Gap: other tests edit the plan only before a send back.
test('a new round keeps the review plan, and the names of the first round still work', async () => {
  const world = await open_world();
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
});
