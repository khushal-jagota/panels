import { expect, test, vi } from 'vitest';
import { open_world, type World } from './driver.ts';

// Each world starts a server and its database reader thread and commits many times to the disk.
// That work alone takes five seconds on a busy runner.
vi.setConfig({ testTimeout: 30_000 });

async function open_final_stage(world: World, tickets: string[]): Promise<void> {
  await world.settle();
  for (const ticket of tickets) await world.work(ticket, 'What changes.');
  await world.settle();
  for (const ticket of tickets) await world.work(ticket, 'Implementation.');
  await world.settle();
  world.take();
}

test('the Manager hears one batch of outside approvals, with a deleted Ticket removed from the held batch', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const supervisor = { manager };
  const options = { supervisor, ceiling: 'needs_consequences' } as const;
  const owner_approved = await world.create({ ...options, title: 'Owner approval' });
  const chief_approved = await world.create({ ...options, title: 'Chief approval' });
  const deleted = await world.create({ ...options, title: 'Deleted Ticket' });
  const tickets = [owner_approved, chief_approved, deleted];
  await open_final_stage(world, tickets);
  for (const ticket of tickets) await world.work(ticket, 'Work landed.\nExtra details.');
  expect((await world.owner.message('chief', 'Review the final proposal.')).status).toBe(200);
  await world.settle();
  expect((await world.owner.message(supervisor, 'Hold this turn open.')).status).toBe(200);
  world.stop_steering();
  world.take();

  const note = 'The empty state does not fit.\nSee the second picture.';
  expect((await world.owner.approve(owner_approved, { note })).status).toBe(200);
  expect((await world.chief().approve(chief_approved)).status).toBe(200);
  expect((await world.owner.approve(deleted)).status).toBe(200);
  await world.settle({ busy_supervisors: true });
  expect(world.take()).toEqual([]);
  expect((await world.owner.delete(deleted)).status).toBe(200);
  await world.end_supervisor_turn(supervisor);
  await world.settle();

  const notices = world.take();
  expect(notices).toMatchObject([{ to: `manager:${manager}`, kind: 'notice' }]);
  expect(notices[0]!.text).toContain(
    `- A note from the User on finished work. Ticket \`${owner_approved}\` (Owner approval) is Done, ` +
      'and no Worker gets this note. You decide what to do with it: start new work, tell another agent, ' +
      'or do nothing. The note:\n  The empty state does not fit.\n  See the second picture.\n',
  );
  expect(notices[0]!.text).toContain(
    `Ticket \`${chief_approved}\` (Chief approval) reached Done. The Boss approved. Work landed.`,
  );
  expect(notices[0]!.text).not.toContain(deleted);
  expect(notices[0]!.text).not.toContain('Extra details.');
});

test('the Manager hears about automatic acceptance but never its own approval, and gets a note after its archive ends', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const supervisor = { manager };
  const options = { supervisor, ceiling: 'needs_consequences', holder: supervisor } as const;
  const self = await world.create(options);
  const automatic = await world.create(options);
  const unheard = await world.create(options);
  await open_final_stage(world, [self, automatic, unheard]);

  await world.work(self, 'Manager reviewed the work.');
  await world.settle();
  world.take();
  expect((await world.manager(manager).approve(self, { note: 'Good.' })).status).toBe(200);
  await world.settle();
  expect(await world.ticket(self)).toMatchObject({ stage: 'done' });
  expect(world.take()).toEqual([]);

  expect((await world.owner.edit(automatic, { ceiling: 'done' })).status).toBe(200);
  await world.work(automatic, 'Automatic result.');
  await world.settle();
  expect(await world.ticket(automatic)).toMatchObject({ stage: 'done' });
  const notices = world.take();
  expect(notices).toMatchObject([{ to: `manager:${manager}`, kind: 'notice', ticket: automatic }]);
  expect(notices[0]!.text).toContain('Regular Staff accepted automatically. Automatic result.');

  // The note waits behind the Manager's turn when the Manager is archived.
  await world.work(unheard, 'Landed.');
  await world.settle();
  world.stop_steering();
  expect((await world.owner.message(supervisor, 'Hold this turn open.')).status).toBe(200);
  expect((await world.owner.approve(unheard, { note: 'Start a second part.' })).status).toBe(200);
  await world.settle({ busy_supervisors: true });
  world.take();
  expect((await world.archive_manager(manager)).status).toBe(200);
  await world.settle();
  const heard = () =>
    world.take().filter((delivery) => delivery.text.includes('Start a second part.'));
  expect(heard()).toEqual([]);
  expect((await world.restore_manager(manager)).status).toBe(200);
  await world.settle();
  expect(heard()).toMatchObject([{ to: `manager:${manager}`, kind: 'notice' }]);
});

test('final approval during a pause marks the Ticket Done and notifies the Chief', async () => {
  const world = await open_world();
  const ticket = await world.create({ ceiling: 'needs_consequences' });
  await open_final_stage(world, [ticket]);
  await world.work(ticket, 'Work landed.');
  expect((await world.owner.backlog(ticket)).status).toBe(200);
  expect((await world.owner.approve(ticket)).status).toBe(200);
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'done',
    is_backlogged: true,
    needs: 'done',
  });
  expect(world.take()).toMatchObject([{ to: 'chief', kind: 'notice', ticket }]);
});
