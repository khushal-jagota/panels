/** Command stages: a stage whose step is one command that Regular Staff runs on the Ticket's machine.
 *
 * Distinct risk: the core must turn a run's ending into exactly one of a proposal, a fail or a
 * resume, by attempt, and keep the command and the Worker apart. The machine transport has its
 * own cases in `command_runs.test.ts`; here the case plays the machine through the home's real
 * run records and receiver, so the mover, readiness, `apply()` and the needs run for real. */
import { expect, test } from 'vitest';
import { open_world, type World } from './driver.ts';

const CHECKS = {
  text: 'npm test',
  time_limit_seconds: 600,
  secret_names: [] as string[],
  safe_to_rerun: false,
};
type ChecksSetup = Partial<typeof CHECKS> & { after_fail?: unknown };
/** Brief, then the Worker's work, then the command's checks, then the Worker's review. */
function workflow({ after_fail, ...command }: ChecksSetup = {}) {
  return {
    label: 'Checked work',
    guidance: '',
    stages: [
      {
        id: 'needs_brief',
        label: 'Brief',
        gating_field: 'brief',
        is_terminal: false,
        ownership_mode: 'worker',
        instructions: '',
      },
      {
        id: 'needs_work',
        label: 'Work',
        gating_field: 'work',
        is_terminal: false,
        ownership_mode: 'worker',
        instructions: '',
      },
      {
        id: 'needs_checks',
        label: 'Checks',
        gating_field: 'checks',
        is_terminal: false,
        ownership_mode: 'command',
        instructions: '',
        command: { ...CHECKS, ...command },
        ...(after_fail === undefined ? {} : { after_fail }),
      },
      {
        id: 'needs_review',
        label: 'Review',
        gating_field: 'review',
        is_terminal: false,
        ownership_mode: 'worker',
        instructions: '',
      },
      {
        id: 'done',
        label: 'Done',
        gating_field: null,
        is_terminal: true,
        ownership_mode: null,
        instructions: '',
      },
    ],
    fields: [
      { id: 'brief', label: 'Brief' },
      { id: 'work', label: 'Work' },
      { id: 'checks', label: 'Checks' },
      { id: 'review', label: 'Review' },
    ],
  };
}
/** A Ticket whose Worker filed its work, so its command stage is next. */
async function at_checks(world: World, command: ChecksSetup = {}) {
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_checks',
    holder: { manager },
    workflow: workflow(command),
  });
  await world.settle();
  world.take();
  await world.work(ticket, 'The work.');
  await world.settle();
  return { ticket, manager };
}

test('a command starts while the Worker is in a turn, and its output is the proposal at the ceiling', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_checks',
    holder: { manager },
    workflow: workflow(),
  });
  await world.settle();
  world.take();
  // The Worker files its work, and its turn still runs. Worker status does not gate a stage, so
  // the command starts at once.
  expect((await world.worker(ticket).propose(ticket, 'The work.')).status).toBe(200);
  await world.settle();
  expect(await world.turn_running(ticket)).toBe(true);
  expect(world.command_runs).toMatchObject([
    {
      ticket_id: ticket,
      command_text: 'npm test',
      time_limit_seconds: 600,
      context: {
        stage: { id: 'needs_checks', field: 'checks' },
        accepted_fields: { brief: 'Agreed brief.', work: 'The work.' },
        decision_notes: [],
        secret_names: [],
      },
    },
  ]);
  expect(world.take()).toEqual([]);
  expect(await world.ticket(ticket)).toMatchObject({ ticket_status: 'agent_owned' });
  await world.end_turn(ticket);

  world.end_command(ticket, { output: 'All 12 checks pass.\n', checkout_changed: true });
  await world.settle();
  const attempt = world.command_runs[0]!.attempt_id;
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_checks',
    ticket_status: 'awaiting_approval',
    pending_proposal: {
      field: 'checks',
      body: 'All 12 checks pass.\n',
      proposed_by: 'command',
      command_run: { run_record: `command-runs/${attempt}`, checkout_changed: true },
    },
  });
  expect(world.take()).toMatchObject([{ to: `manager:${manager}`, kind: 'notice' }]);

  // The next agent stage's opener names the command stage and its run record.
  expect((await world.manager(manager).approve(ticket)).status).toBe(200);
  await world.settle();
  const [opener] = world.take().filter((delivery) => delivery.kind === 'step_opener');
  expect(opener).toMatchObject({ to: `ticket:${ticket}`, stage: 'needs_review' });
  expect(opener!.text).toContain(
    `The Stage before this one, 'Checks', was a command that Regular Staff ran. ` +
      `Its run record is in your Ticket folder at artifacts/command-runs/${attempt}/`,
  );
  expect(opener!.text).toContain('The checkout changed during that run.');
});

test('a fail stops the stage and tells the supervisor once, and a rerun that exits 0 files whatever it printed', async () => {
  const world = await open_world();
  const { ticket, manager } = await at_checks(world);
  expect(world.command_runs).toHaveLength(1);
  world.end_command(ticket, { exit_status: 1, output: '3 checks fail.\n', log_tail: '- E: disk' });
  await world.settle();
  const first = world.command_runs[0]!.attempt_id;
  const reason = `the command exited with status 1. Its log ends:\n  - E: disk\n  Log: /files/tickets/${ticket}/artifacts/command-runs/${first}/log.txt`;
  expect(await world.ticket(ticket)).toMatchObject({
    stage: 'needs_checks',
    ticket_status: 'errored',
    pending_proposal: null,
  });
  // The supervisor hears of it once. The Worker is not woken, and nothing runs again.
  const notices = world.take();
  expect(notices).toMatchObject([{ to: `manager:${manager}`, kind: 'notice' }]);
  // The path ends its line, so an agent copies it whole.
  expect(notices[0]!.text).toContain(`${reason}\n`);
  await world.settle();
  expect(world.take()).toEqual([]);
  expect(world.command_runs).toHaveLength(1);

  // The Worker can rerun the command of its own Ticket, but no other act of a restart is its own.
  // It asked, so it hears of the fail as well as the supervisor.
  const reruns = { status: 200, body: { reruns_command: true, step_queued: true } };
  const refused = { status: 400, body: { error: { code: 'agent_forbidden' } } };
  const worker = world.worker(ticket);
  expect(await worker.restart_worker(ticket)).toMatchObject(refused);
  expect(await worker.rerun(ticket)).toMatchObject(reruns);
  await world.settle();
  expect(world.command_runs).toHaveLength(2);
  expect(world.take()).toEqual([]);
  world.end_command(ticket, { exit_status: 1, log_tail: 'E: still no disk' });
  await world.settle();
  const heard = world.take();
  expect(heard.map(({ to, kind }) => `${to} ${kind}`).sort()).toEqual([
    `manager:${manager} notice`,
    `ticket:${ticket} notice`,
  ]);
  for (const { text } of heard) expect(text).toContain('E: still no disk');

  // A supervisor's rerun fails to the supervisor only. An agent stage has no command to rerun.
  expect(await world.manager(manager).rerun(ticket)).toMatchObject(reruns);
  await world.settle();
  world.end_command(ticket, { exit_status: 1 });
  await world.settle();
  expect(world.take()).toMatchObject([{ to: `manager:${manager}`, kind: 'notice' }]);
  const agent_stage = await world.create({
    supervisor: { manager },
    ceiling: 'needs_checks',
    holder: { manager },
    workflow: workflow(),
  });
  await world.settle();
  world.take();
  expect(await world.worker(agent_stage).rerun(agent_stage)).toMatchObject({
    status: 400,
    body: { error: { message: 'This Stage has no command to rerun' } },
  });
  expect(await world.worker(agent_stage).rerun(ticket)).toMatchObject(refused);

  expect(await world.owner.restart_worker(ticket)).toMatchObject(reruns);
  await world.settle();
  expect(world.command_runs).toHaveLength(4);
  expect(world.command_runs[3]!.context).toMatchObject({ decision_notes: [] });

  // Risk: a command that passes quietly, or prints more than a result carries, fails its stage
  // instead of filing what it has. A cut output must link the file that keeps the rest.
  world.end_command(ticket, { output: '' });
  await world.settle();
  const record = (run: number, file = 'run.json') =>
    `/files/tickets/${ticket}/artifacts/command-runs/${world.command_runs[run]!.attempt_id}/${file}`;
  expect(await world.ticket(ticket), 'no output').toMatchObject({
    ticket_status: 'awaiting_approval',
    pending_proposal: {
      body: `The command exited 0 with no output. Run record: ${record(3)}\n`,
      proposed_by: 'command',
    },
  });
  world.take();
  expect((await world.manager(manager).send_back(ticket, 'Print the full log.')).status).toBe(200);
  await world.settle();
  world.end_command(ticket, { output: 'Line 1 of many.\n', output_too_large: true });
  await world.settle();
  expect(await world.ticket(ticket), 'output too large to carry').toMatchObject({
    ticket_status: 'awaiting_approval',
    pending_proposal: {
      body: `Line 1 of many.\n\n*The output was cut here. The run record keeps the rest, up to 16 MB: ${record(4, 'output.md')}*\n`,
    },
  });

  // Risk: a stage with parts keeps an output that does not fill them, so its card has no words. The
  // output passes the check of a Worker's proposal, or the run fails and says why.
  world.set_structure(ticket, 'needs_checks_2', [
    { id: 'verdict', kind: 'text', label: 'Verdict', guidance: 'One line.', max_characters: 20 },
    { id: 'slow', kind: 'text', label: 'Slow checks', guidance: 'If any.', optional: true },
  ]);
  const checks = world.manager(manager);
  expect((await checks.send_back(ticket, 'Fill the parts.')).status).toBe(200);
  await world.settle();
  const both = '=== verdict\nAll pass.\n=== slow\nThe build.\n';
  for (const [ended, why] of [
    [{ output: 'All checks pass.\n' }, 'the proposal check refused the output'],
    [{ output: '' }, 'the proposal check refused the output'],
    [{ output: both.replace('All', 'x'.repeat(20)) }, 'The limit is 20'],
    [{ output: both, output_too_large: true }, 'parts of it are missing'],
  ] as const) {
    world.take();
    world.end_command(ticket, ended);
    await world.settle();
    expect(await world.ticket(ticket), why).toMatchObject({
      ticket_status: 'errored',
      pending_proposal: null,
    });
    expect(world.take().map(({ text }) => text)).toEqual([expect.stringContaining(why)]);
    expect((await checks.rerun(ticket)).status).toBe(200);
    await world.settle();
  }
  world.end_command(ticket, { output: both });
  await world.settle();
  expect((await world.ticket(ticket)).pending_proposal).toMatchObject({
    body: '### Verdict\n\nAll pass.\n\n### Slow checks\n\nThe build.',
    proposed_by: 'command',
  });
  // Each run prints the whole proposal, so a part that it leaves out is gone.
  expect((await checks.send_back(ticket, 'Run it again.')).status).toBe(200);
  await world.settle();
  world.end_command(ticket, { output: '=== verdict\nAll fast.\n' });
  await world.settle();
  expect((await world.ticket(ticket)).pending_proposal.body).toBe('### Verdict\n\nAll fast.');

  // Risk: a fail that adds stages loses the failed run, wakes the wrong agent, or never ends.
  {
    const { ticket, manager } = await at_checks(world, { after_fail: 'repair' });
    const runs = () => world.command_runs.filter((run) => run.ticket_id === ticket);
    const labels = async () =>
      (await world.ticket(ticket)).workflow.stages.map(({ label }: { label: string }) => label);
    world.end_command(ticket, { exit_status: 1, log_tail: '```\n- 2 checks fail' });
    await world.settle();
    expect(await labels()).toEqual([
      'Brief',
      'Work',
      'Checks',
      'Repair',
      'Checks 2',
      'Review',
      'Done',
    ]);
    const first = runs()[0]!.attempt_id;
    expect(await world.ticket(ticket)).toMatchObject({
      stage: 'needs_repair',
      ticket_status: 'agent_owned',
      field_approvals: { checks: { method: 'failed', principal: null, display_label: 'Failed' } },
      // The Reviewer of the command waits at its new round, and nobody reviews the repair.
      stage_reviewers: { needs_repair: null, needs_checks_2: { id: manager } },
      field_values: {
        checks:
          'The command exited with status 1.\n\nIts log ends:\n\n' +
          '````\n```\n- 2 checks fail\n````\n\n' +
          `[Log](/files/tickets/${ticket}/artifacts/command-runs/${first}/log.txt)`,
      },
    });
    // Only the Worker hears of it.
    const [opener, ...others] = world.take();
    expect(others).toEqual([]);
    expect(opener).toMatchObject({ to: `ticket:${ticket}`, kind: 'step_opener' });
    expect(opener!.text).toContain("'Checks', failed. How it ended is below.");
    expect(opener!.text).toContain('- 2 checks fail');
    expect(opener!.text).toContain('Do not weaken the check');

    await world.work(ticket, 'The disk was full.');
    await world.settle();
    expect(runs()).toHaveLength(2);
    // A script reads the names of the first round, and a failed run is not a result.
    expect(runs()[1]!.context).toMatchObject({
      stage: { id: 'needs_checks', field: 'checks' },
      accepted_fields: { work: 'The work.', repair: 'The disk was full.' },
    });
    expect(runs()[1]!.context.accepted_fields).not.toHaveProperty('checks');

    world.end_command(ticket, { ending: 'timed_out', exit_status: null });
    await world.settle();
    world.take();
    await world.work(ticket, 'A test hung.');
    await world.settle();
    world.take();
    world.end_command(ticket, { exit_status: 1 });
    await world.settle();
    expect(await labels()).toEqual([
      'Brief',
      'Work',
      'Checks',
      'Repair',
      'Checks 2',
      'Repair 2',
      'Checks 3',
      'Review',
      'Done',
    ]);
    expect(await world.ticket(ticket)).toMatchObject({
      stage: 'needs_checks_3',
      ticket_status: 'errored',
    });
    const notices = world.take();
    expect(notices).toMatchObject([{ to: `manager:${manager}`, kind: 'notice' }]);
    expect(notices[0]!.text).toContain('exited with status 1, after 2 repairs.');

    // The supervisor's rerun can still pass, and the next stage follows.
    expect((await world.manager(manager).rerun(ticket)).status).toBe(200);
    await world.settle();
    world.end_command(ticket, { output: 'All checks pass.\n' });
    await world.settle();
    expect((await world.manager(manager).approve(ticket)).status).toBe(200);
    await world.settle();
    expect(await world.ticket(ticket)).toMatchObject({ stage: 'needs_review' });
  }
});

// Risk: the run's late result replaces the proposal, or lands on the next stage, or the next
// agent starts in the folder while the command still runs there.
test("a Worker can file a command stage's proposal, and the next stage opens once the run ends", async () => {
  const world = await open_world();
  const { ticket, manager } = await at_checks(world);
  expect((await world.worker(ticket).propose(ticket, 'My own checks.')).status).toBe(200);
  await world.settle();
  expect(world.command_stops).toEqual([
    { attempt_id: world.command_runs[0]!.attempt_id, ticket_id: ticket },
  ]);
  const { pending_proposal } = await world.ticket(ticket);
  expect(pending_proposal).toMatchObject({ field: 'checks', body: 'My own checks.' });
  expect(pending_proposal.proposed_by).not.toBe('command');
  world.take();
  expect((await world.manager(manager).approve(ticket)).status).toBe(200);
  await world.settle();
  expect(world.take()).toEqual([]);
  world.end_command(ticket, { output: 'All 12 checks pass.\n' });
  await world.settle();
  expect(world.take()).toMatchObject([
    { to: `ticket:${ticket}`, kind: 'step_opener', stage: 'needs_review' },
  ]);
  expect(await world.ticket(ticket)).toMatchObject({
    pending_proposal: null,
    field_values: { checks: 'My own checks.' },
  });
});

// Risk: an approval moves the Ticket to Done, and a Worker's turn from before goes on for good. Or
// a command finishes the Ticket by itself, and cuts the Worker's last turn off.
test('an approval that completes the Ticket stops the turn that its Worker still runs, and a command that does lets it finish', async () => {
  const world = await open_world();
  const [brief, work, checks, , done] = workflow().stages;
  for (const by of ['approval', 'command']) {
    const ticket = await world.create({
      ceiling: 'needs_checks',
      workflow: {
        ...workflow(),
        stages: [brief, work, checks, done],
        fields: workflow().fields.filter((field) => field.id !== 'review'),
      },
    });
    await world.settle();
    expect((await world.worker(ticket).propose(ticket, 'The work.')).status, by).toBe(200);
    await world.settle();
    if (by === 'command')
      expect((await world.owner.edit(ticket, { ceiling: 'done' })).status, by).toBe(200);
    // The last stage before Done fails and reruns as any other stage does.
    world.end_command(ticket, { exit_status: 1 });
    await world.settle();
    expect(await world.ticket(ticket), by).toMatchObject({ ticket_status: 'errored' });
    expect((await world.worker(ticket).rerun(ticket)).status, by).toBe(200);
    await world.settle();
    world.end_command(ticket);
    await world.settle();
    expect(await world.turn_running(ticket), by).toBe(true);
    if (by === 'approval') {
      expect((await world.owner.approve(ticket)).status, by).toBe(200);
      await world.settle();
    }
    expect(await world.ticket(ticket), by).toMatchObject({ stage: 'done' });
    expect(await world.turn_running(ticket), by).toBe(by === 'command');
  }
});

// Risk: a deploy command runs twice, or a run that never started stops the stage.
// Risk: a command reads a key that its stage did not declare, or after its run ended. The home is
// the one place that serves a value, so these are its rules. The machine's relay and redaction
// have their real-process case in `command_runs/machine.test.ts`.
test('a command reads only its declared keys while it runs, runs again if it never started, and fails if an interruption is not safe to rerun', async () => {
  const world = await open_world();
  world.save_credential('reviewer_api', { kind: 'bearer', token: 'synthetic-token' });
  world.save_credential('store_signing', {
    kind: 'fields',
    fields: { key_id: 'synthetic-id', private_key: 'synthetic-pem' },
  });
  world.save_credential('undeclared_api', { kind: 'bearer', token: 'other-token' });
  const { ticket } = await at_checks(world, {
    secret_names: ['reviewer_api', 'store_signing', 'missing_api'],
  });
  expect(world.command_runs).toHaveLength(1);
  expect(world.read_command_credential(ticket, 'reviewer_api')).toEqual({
    value: 'synthetic-token',
  });
  expect(world.read_command_credential(ticket, 'store_signing', { field: 'key_id' })).toEqual({
    value: 'synthetic-id',
  });
  expect(() => world.read_command_credential(ticket, 'store_signing')).toThrow(
    'The credential "store_signing" holds several values. Name one with --field: key_id, private_key.',
  );
  expect(() => world.read_command_credential(ticket, 'undeclared_api')).toThrow(
    'This command stage does not declare the credential "undeclared_api". Add it to the stage\'s secret names.',
  );
  expect(() => world.read_command_credential(ticket, 'missing_api')).toThrow(
    'No credential is named "missing_api". Ask the owner to save it.',
  );

  const unread = { exit_status: null, output: null, started_at_ms: null };
  world.end_command(ticket, { ...unread, ending: 'not_started' });
  await world.settle();
  expect(world.command_runs).toHaveLength(2);
  expect(world.take()).toEqual([]);
  // No start time is no proof, because a damaged record has none either.
  world.end_command(ticket, {
    ...unread,
    ending: 'interrupted',
    detail: 'Machine code restarted while the command ran.',
  });
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({ ticket_status: 'errored' });
  expect(world.take()[0]!.text).toContain(
    'the command was interrupted: Machine code restarted while the command ran. Run record: ',
  );
  // Talk with the Worker does not repair a failed command.
  await world.owner.message({ ticket }, 'What happened?');
  await world.settle();
  expect(await world.ticket(ticket)).toMatchObject({
    ticket_status: 'errored',
    agent_state: 'working',
  });
  expect(world.command_runs).toHaveLength(2);
  expect(() => world.read_command_credential(ticket, 'reviewer_api')).toThrow(
    `The command run for attempt ${world.command_runs[1]!.attempt_id} has ended.`,
  );

  // Risk: the stages that an author wrote are lost, or a run that broke asks for a repair.
  {
    const { ticket, manager } = await at_checks(world, {
      after_fail: [
        { label: 'Find the cause', instructions: 'Name the cause.', reviewer: 'supervisor' },
        { label: 'Repair', instructions: 'Repair it.' },
      ],
    });
    world.end_command(ticket, { ending: 'failed', exit_status: null, detail: 'no folder' });
    await world.settle();
    expect(await world.ticket(ticket)).toMatchObject({
      stage: 'needs_checks',
      ticket_status: 'errored',
    });
    expect((await world.manager(manager).rerun(ticket)).status).toBe(200);
    await world.settle();
    world.take();
    world.end_command(ticket, { exit_status: 1 });
    await world.settle();
    expect(await world.ticket(ticket)).toMatchObject({
      stage: 'needs_find_the_cause',
      stage_reviewers: {
        needs_find_the_cause: { kind: 'manager', id: manager },
        needs_repair: null,
        needs_checks_2: { kind: 'manager', id: manager },
      },
    });
    // The supervisor can correct the command that runs again, and it stays a round of the first.
    const command = { ...CHECKS, text: 'npm run checks' };
    const corrected = await world.manager(manager).edit(ticket, {
      remove_stages: ['needs_checks_2'],
      add_stages: [{ before: 'needs_review', id: 'needs_checks_2', command }],
    });
    expect(corrected.status).toBe(200);
    const { workflow: changed } = await world.ticket(ticket);
    expect(changed.stages).toContainEqual(
      expect.objectContaining({ id: 'needs_checks_2', repeats: 'needs_checks', command }),
    );
    expect((await world.worker(ticket).propose(ticket, 'The disk.')).status).toBe(200);
    await world.settle();
    expect(await world.ticket(ticket)).toMatchObject({ ticket_status: 'awaiting_approval' });
  }
});

test('an interruption resumes a command that is safe to rerun, with its notes, up to the core cap', async () => {
  const world = await open_world();
  const { ticket, manager } = await at_checks(world, { safe_to_rerun: true });
  world.end_command(ticket);
  await world.settle();
  world.take();
  expect((await world.manager(manager).send_back(ticket, 'Run the slow suite too.')).status).toBe(
    200,
  );
  await world.settle();
  for (let run = 2; run <= 4; run++) {
    expect(world.command_runs).toHaveLength(run);
    // A command keeps nothing between runs, so each resumed run gets the note again.
    expect(world.command_runs[run - 1]!.context).toMatchObject({
      decision_notes: [expect.stringContaining('Run the slow suite too.')],
    });
    world.end_command(ticket, { ending: 'interrupted', exit_status: null, output: null });
    await world.settle();
  }
  // Two resumes in a row, then the core's cap errors the attempt.
  expect(world.command_runs).toHaveLength(4);
  expect(await world.ticket(ticket)).toMatchObject({ ticket_status: 'errored' });
  expect(world.take().at(-1)!.text).toContain('the step was cut off 3 times in a row');
  // No run gave its output, so nothing proves that a command had the note. A restart gives it.
  expect((await world.owner.restart_worker(ticket)).status).toBe(200);
  await world.settle();
  expect(world.command_runs[4]!.context).toMatchObject({
    decision_notes: [expect.stringContaining('Run the slow suite too.')],
  });
});

test('a send back runs the command again with its note, and a restart, a send back or a delete stops a run', async () => {
  const world = await open_world();
  const { ticket, manager } = await at_checks(world);
  world.end_command(ticket);
  await world.settle();
  world.take();
  // A command stage refuses a send back with files, with or without text, and keeps the proposal.
  const picture = await world.upload_picture(manager, ticket, 'error.png');
  for (const note of [null, 'Look at this screenshot.']) {
    expect(await world.manager(manager).send_back(ticket, note, [picture.piece])).toMatchObject({
      status: 400,
      body: { error: { code: 'validation', message: 'A command gets only the text, not files.' } },
    });
  }
  await world.settle();
  expect(world.command_runs).toHaveLength(1);
  expect((await world.ticket(ticket)).pending_proposal).not.toBeNull();
  expect((await world.manager(manager).send_back(ticket, 'Run the slow suite too.')).status).toBe(
    200,
  );
  await world.settle();
  expect(world.command_runs).toHaveLength(2);
  expect(world.command_runs[1]!.context).toMatchObject({
    decision_notes: [expect.stringContaining('Run the slow suite too.')],
  });
  // The Worker hears nothing of a command stage's send back.
  expect(world.take().filter((delivery) => delivery.to === `ticket:${ticket}`)).toEqual([]);

  // A restart while the run goes on stops it, and the next run waits for its end.
  expect(await world.owner.restart_worker(ticket)).toMatchObject({
    status: 200,
    body: { reruns_command: true, step_waits_for: 'the last command is still being stopped' },
  });
  await world.settle();
  expect(world.command_stops).toEqual([
    { attempt_id: world.command_runs[1]!.attempt_id, ticket_id: ticket },
  ]);
  expect(world.command_runs).toHaveLength(2);
  world.end_command(ticket, { ending: 'stopped', exit_status: null, output: null });
  await world.settle();
  // The stopped run gave no output, so the next one gets the note too.
  expect(world.command_runs).toHaveLength(3);
  expect(world.command_runs[2]!.context).toMatchObject({
    decision_notes: [expect.stringContaining('Run the slow suite too.')],
  });
  expect(await world.ticket(ticket)).toMatchObject({ ticket_status: 'agent_owned' });

  // The Worker's own proposal can go back while the run is still being stopped.
  expect((await world.worker(ticket).propose(ticket, 'My own checks.')).status).toBe(200);
  expect((await world.manager(manager).send_back(ticket, 'Use the command.')).status).toBe(200);
  await world.settle();
  expect(world.command_stops.at(-1)!.attempt_id).toBe(world.command_runs[2]!.attempt_id);
  expect(world.command_runs).toHaveLength(3);
  world.end_command(ticket, { ending: 'stopped', exit_status: null, output: null });
  await world.settle();
  expect(world.command_runs[3]!.context).toMatchObject({
    decision_notes: expect.arrayContaining([expect.stringContaining('Use the command.')]),
  });

  // A running command never holds a delete up, and the mover stops the run.
  const last = world.command_runs[3]!.attempt_id;
  expect((await world.owner.delete(ticket)).status).toBe(200);
  await world.settle();
  expect(world.command_stops, 'stops after the delete').toHaveLength(3);
  expect(world.command_stops[2]).toEqual({ attempt_id: last, ticket_id: ticket });
  // The stopped run's result reaches a Ticket that is gone, and changes nothing.
  world.end_command(ticket, { ending: 'stopped', exit_status: null, output: null });
  await world.settle();
  expect(world.command_runs, 'runs after the delete').toHaveLength(4);
});

// Risk: a command reads an approval's note and marks it read, so the next agent never gets it.
test('an approval note before a command reaches the command and then the next agent', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_work',
    holder: { manager },
    workflow: workflow(),
  });
  await world.settle();
  world.take();
  await world.work(ticket, 'The work.');
  await world.settle();
  world.take();
  // The approval names no Reviewer for the command stage, so the present one stays.
  const approved = await world.manager(manager).approve(ticket, {
    ceiling: 'needs_checks',
    holder: null,
    note: 'Skip the flaky suite.',
  });
  expect(approved.status).toBe(200);
  await world.settle();
  expect(world.command_runs[0]!.context).toMatchObject({
    decision_notes: [expect.stringContaining('Skip the flaky suite.')],
  });
  world.end_command(ticket);
  await world.settle();
  world.take();
  // The command's send back note is the command's alone. The approval's note goes on.
  expect((await world.manager(manager).send_back(ticket, 'Run it once more.')).status).toBe(200);
  await world.settle();
  world.end_command(ticket);
  await world.settle();
  world.take();
  const { proposal_id } = (await world.ticket(ticket)).pending_proposal;
  expect((await world.manager(manager).approve(ticket, { note: 'Keep it short.' })).status).toBe(
    200,
  );
  const early = await world.worker(ticket).propose(ticket, 'Review.');
  expect(early.body.error.message).toMatch(
    new RegExp(
      '^Not filed\\. This proposal does not name the last of these notes\\. Read them:\n' +
        'Manager .* approved the .* proposal #1 with a note:\n  Skip the flaky suite\\.\n' +
        `Manager .* approved the .* proposal #${proposal_id} with a note:\n  Keep it short\\.\n` +
        `Change your work .* file again with --read-note ${proposal_id}\\.$`,
    ),
  );
  await world.settle();
  const [opener] = world.take().filter((delivery) => delivery.to === `ticket:${ticket}`);
  expect(opener).toMatchObject({ kind: 'step_opener', stage: 'needs_review' });
  expect(opener!.text).toContain('Keep it short.');
  expect(opener!.text).toContain('Skip the flaky suite.');
  expect(opener!.text).not.toContain('Run it once more.');
});

test('a Ticket that starts at a command stage needs no Worker, and its send back still runs', async () => {
  const world = await open_world();
  const manager = await world.create_manager();
  const [brief, , checks, review, done] = workflow().stages;
  const ticket = await world.create({
    supervisor: { manager },
    ceiling: 'needs_checks',
    holder: { manager },
    workflow: {
      ...workflow(),
      stages: [brief, checks, review, done],
      fields: workflow().fields.filter((field) => field.id !== 'work'),
    },
  });
  await world.settle();
  expect(world.command_runs).toHaveLength(1);
  expect((await world.ticket(ticket)).conversation_id).toBeNull();
  world.end_command(ticket);
  await world.settle();
  world.take();
  expect((await world.manager(manager).send_back(ticket, 'Once more.')).status).toBe(200);
  await world.settle();
  expect(world.command_runs).toHaveLength(2);
  expect(world.command_runs[1]!.context).toMatchObject({
    decision_notes: [expect.stringContaining('Once more.')],
  });
});
