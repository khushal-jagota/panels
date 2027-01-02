import { expect, test } from 'vitest';
import { open_world } from './driver.ts';

// Risk: a Ticket runs on another account than the one a person chose, or stops and nobody hears
// why. The last part also proves that a failed turn alerts The Boss who supervises the Ticket
// (incident #11), and that a restart after a failed turn starts one fresh step (incidents #14, #26,
// #37).
test('a Ticket runs on its account, and a start or turn that the account ends says why', async () => {
  const world = await open_world();
  const { owner } = world;
  expect((await owner.add_account('codex', 'Work')).status).toBe(400);
  expect((await owner.add_account('codex', 'Work', 'work')).status).toBe(400);
  const work = (await owner.add_account('codex', 'Work', 'Personal')).body.account_id;
  const team = (await owner.add_account('codex', 'Team 2')).body.account_id;
  const create = (account?: string) =>
    world.create({
      supervisor: 'chief',
      ceiling: 'needs_what_changes',
      model: 'south-2-3',
      account,
    });
  const run_on = (employee_account_id: string | null) => ({
    employee_backend: 'codex',
    employee_launch_model: 'south-2-3',
    employee_account_id,
  });
  const ticket = await create(work);
  const refused = async (reason: string, notice = 'could not start') => {
    await world.settle();
    const detail = await world.ticket(ticket);
    expect(detail).toMatchObject({ needs: 'errored', worker_error_reason: reason });
    expect(world.take()).toMatchObject([
      { to: 'chief', kind: 'notice', ticket, text: expect.stringContaining(notice) },
    ]);
  };
  const { name: machine } = (await world.ticket(ticket)).machine ?? { name: 'Home' };

  // Older machine code would silently use the login of the machine.
  await refused(`could not start (machine_code_old): Update Regular Staff on ${machine} first.`);
  world.machine_takes_accounts(true);
  world.sign_out(work);
  expect((await owner.restart_worker(ticket)).status).toBe(200);
  await refused(
    `could not start (account_not_signed_in): The account "Work" is not signed in on ${machine}.`,
  );

  // The accounts belong to the person. The Boss has the same rights, and no other agent has them.
  const mine = await world.chief().add_account('codex', 'Mine');
  expect(mine.status).toBe(200);
  expect((await world.chief().remove_account(mine.body.account_id)).status).toBe(200);

  // Restart and retry takes another account, and the Ticket keeps it.
  expect((await owner.restart_worker(ticket, run_on(team))).status).toBe(200);
  await world.settle();
  expect(world.started_on(ticket)).toEqual([team]);
  expect(await world.ticket(ticket)).toMatchObject({
    needs: 'working',
    employee_account_id: team,
  });
  world.take();

  // A change to the program default leaves the saved Worker type and its Workers on their account.
  const plain = await create();
  await world.settle();
  expect(world.started_on(plain)).toEqual([null]);
  expect(await world.ticket(plain)).toMatchObject({ employee_account_id: 'codex' });
  expect((await owner.make_default_account(work)).status).toBe(200);
  expect((await owner.make_default_account(team)).status).toBe(200);
  const later = await create();
  await world.settle();
  expect(world.started_on(later)).toEqual([null]);
  expect(await world.ticket(plain)).toMatchObject({ employee_account_id: 'codex' });
  expect(await world.ticket(later)).toMatchObject({ employee_account_id: 'codex' });
  world.take();

  // An agent that reviews names an account too. The supervisor hears why it could not start.
  const reviewer = { kind: 'agent', id: `codex@${work}/south-2-3/high` };
  const chosen = await owner.edit(later, { stage_reviewers: { needs_what_changes: reviewer } });
  expect(chosen.status).toBe(200);
  await world.work(later);
  await world.settle();
  expect(world.take()).toMatchObject([
    {
      to: 'chief',
      text: expect.stringContaining(`The account "Work" is not signed in on ${machine}.`),
    },
  ]);

  await world.reach_limit(ticket, { resets_at: null, this_model_only: false });
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    needs: 'errored',
    worker_error_reason: 'the turn failed: Codex account "Team 2" is at its usage limit.',
  });
  expect(world.take()).toMatchObject([{ to: 'chief', kind: 'notice', ticket }]);

  // A restart after a failed turn keeps the choice, and starts one fresh step.
  const failed = (await world.ticket(ticket)).conversation_id;
  const restarted = await owner.restart_worker(ticket);
  expect(restarted).toMatchObject({ status: 200, body: { step_queued: true } });
  await world.settle();
  const fresh = await world.ticket(ticket);
  expect(fresh).toMatchObject({
    needs: 'working',
    agent_state: 'working',
    employee_account_id: team,
  });
  expect(fresh.conversation_id).not.toBe(failed);
  expect(world.started_on(ticket)).toEqual([team]);
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_what_changes' },
  ]);

  await world.restart();
  await world.owner.message({ ticket: plain }, 'Go on.');
  await world.settle();
  expect(world.started_on(plain)).toEqual([null, null]);
  world.take();

  // A removal stops the agent that runs. The Ticket does not wait in silence.
  expect((await owner.make_default_account('codex')).status).toBe(200);
  expect(await world.ticket(ticket)).toMatchObject({ agent_state: 'working' });
  expect(await world.remove_running_account(team)).toMatchObject({ status: 200, body: {} });
  await refused('could not start (account_removed): The account "Team 2" was removed.');
  expect((await world.ticket(ticket)).agent_state).not.toBe('working');
  expect((await owner.restart_worker(ticket)).status).toBe(200);
  await refused('could not start (account_removed): The account "Team 2" was removed.');

  // The machine of a Ticket with an added account becomes a cloud computer. A restart keeps the
  // account of the person, and the reason names the account that can run there.
  expect((await owner.restart_worker(ticket, run_on(work))).status).toBe(200);
  await world.settle();
  world.take();
  world.machine_is_in_the_cloud();
  const reason =
    'could not start (account_not_in_cloud): A cloud computer cannot use the account "Work". ' +
    'Choose the account "Personal" (--account "Personal").';
  expect((await owner.restart_worker(ticket)).status).toBe(200);
  await refused(reason, reason);
  expect(await world.ticket(ticket)).toMatchObject({ employee_account_id: work });
  for (const chosen of [undefined, 'codex']) {
    expect(
      (await owner.restart_worker(ticket, { ...run_on(null), employee_account_id: chosen })).status,
    ).toBe(200);
    await world.settle();
    expect(await world.ticket(ticket)).toMatchObject({
      needs: 'working',
      employee_account_id: 'codex',
    });
  }
}, 20_000);
