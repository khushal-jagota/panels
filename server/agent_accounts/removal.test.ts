import { expect, test, vi } from 'vitest';
import { keep_allowance } from '../conversation/account_readings/index.ts';
import { seed_card } from '../conversation/account_readings/fixture.ts';
import { OWNER } from '../core/contracts.ts';
import type { ConversationSystem } from '../conversation/contracts.ts';
import { ExecutorStore } from '../executor/data/runs.ts';
import type { AgentAccountFolder } from '../executor/wire.generated.ts';
import { HOME_MACHINE_ID, ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { read_machine } from '../machines/data.ts';
import { machine_lease_request } from '../machines/fixture.ts';
import { agentReviewerChoice } from '../shared/agentReviewer.ts';
import { decide_after_fail } from '../tickets/logic/rules/decisions.ts';
import { create, edit, fixture, manager, now, read } from '../tests/ticket_fixture.ts';
import {
  account_for_start,
  add_account,
  add_first_accounts,
  change_account,
  list_accounts,
} from './index.ts';
import { account_use, remove_account, removed_accounts } from './removal.ts';
import {
  close_removal_notice,
  keep_removal_reports,
  list_removal_notices,
} from './removal_notices.ts';

const MACHINE = machine_lease_request().identity.executor_incarnation;

// Risk: a removal takes the wrong account, leaves a program without a default, or lets an agent
// keep its rights.
test('home removes only an added account, names a new default and tells how it ended', () => {
  const database = fixture();
  const agent_stops = vi.fn(async () => {});
  const conversations = { force_stop: agent_stops } as unknown as ConversationSystem;
  const add = (program: string, name: string) =>
    database.write((tx) => add_account(tx, { program, name, now })).account_id;
  const remove = (account_id: string, new_default: string | null = null) =>
    remove_account(
      { database, conversations },
      { account_id, new_default, principal: OWNER, now: now + 5 },
    );
  const use = (account_id: string) => database.read((sql) => account_use(sql, account_id));
  const accounts = () => database.read((sql) => sql.all('SELECT * FROM agent_accounts'));
  const defaults = (program: string) =>
    database
      .read((sql) => list_accounts(sql, program))
      .filter(({ is_default }) => is_default)
      .map(({ account_id }) => account_id);

  database.write((tx) => add_first_accounts(tx, now));
  const work = add('claude', 'Work');
  const team = add('claude', 'Team');
  const other = add('codex', 'Work');
  const gone = add('claude', 'Gone');
  database.write((tx) => change_account(tx, work, { is_default: true }));
  remove(gone);
  expect(use(team)).toEqual({
    running_agents: [],
    managers: [],
    open_ticket_count: 0,
    schedule_count: 0,
    reviewing_agent_count: 0,
    new_default_choices: [],
    can_sign_out: true,
  });
  expect(use(add('pi_coding_agent', 'Work')).can_sign_out).toBe(false);
  expect(use(add('hermes_agent', 'Work'))).not.toHaveProperty('sign_out_warning');
  expect(use(other).sign_out_warning).toBe(
    'This can also sign you out of Codex on your other computers.',
  );

  // Each refusal leaves every account as it was.
  const before = accounts();
  for (const [account_id, new_default, message] of [
    ['claude', null, 'The first account cannot be removed.'],
    ['claude', work, 'The first account cannot be removed.'],
    ['', null, 'This account does not exist.'],
    ['acc_unknown', null, 'This account does not exist.'],
    [work, null, 'Choose another account'],
    [work, work, 'Choose another account'],
    [work, other, 'Choose another account'],
    [work, gone, 'Choose another account'],
    [team, 'claude', 'needs no new default'],
  ] as const)
    expect(() => remove(account_id, new_default)).toThrow(message);
  expect(() => use('claude')).toThrow('The first account cannot be removed.');
  expect(accounts()).toEqual(before);

  // What uses the account, beside the same things on another account.
  const reviewer = (account_id: string) => ({
    kind: 'agent' as const,
    id: `claude@${account_id}/model/high`,
  });
  const running = create(database, { title: 'Prune the roses' });
  const idle = create(database, { title: 'Water the ferns' });
  const reviewed = create(database, { title: 'Paint the fence' });
  edit(database, reviewed, { stage_reviewers: { needs_implementation: reviewer(work) } });
  const helper = manager(database, 'Garden');
  const saved = (employee_account_id: string, reviews: string) =>
    JSON.stringify({
      input: { employee_account_id },
      workflow: idle.workflow,
      reviewers: { needs_implementation: reviewer(reviews) },
    });
  const agent = (id: string, account_id: string, kind: string, principal: string) =>
    database.write((tx) => {
      tx.run(
        "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at,machine_id,account_id) VALUES(?,'claude','/garden','full',1,?,?)",
        [id, HOME_MACHINE_ID, account_id],
      );
      tx.run(
        'INSERT INTO executor_child_assignments(executor_incarnation,child_id,conversation_id,principal_kind,principal_id,created_at_ms) VALUES(?,?,?,?,?,1)',
        [MACHINE, id, id, kind, principal],
      );
      tx.run("INSERT INTO machine_runs VALUES(?,?,?,?,?,1,0,'open',?)", [
        id,
        MACHINE,
        id,
        kind,
        principal,
        HOME_MACHINE_ID,
      ]);
      tx.run(
        "INSERT INTO conversation_lifecycle_facts VALUES(?,'turn','1',1,'turn','running',NULL)",
        [id],
      );
      tx.run('INSERT INTO agent_launch_tokens VALUES(?,?)', [`token-${id}`, id]);
    });
  database.write((tx) => {
    for (const [ticket, account_id] of [
      [running, work],
      [idle, work],
      [reviewed, team],
    ] as const)
      tx.run('UPDATE tickets SET employee_account_id=? WHERE id=?', [account_id, ticket.id]);
    tx.run('UPDATE managers SET manager_account_id=? WHERE id=?', [work, helper]);
    for (const [name, next_at, ticket] of [
      ['as Worker', 1, saved(work, team)],
      ['as reviewer', 1, saved(team, work)],
      ['on another account', 1, saved(team, team)],
      ['over', null, saved(work, work)],
    ] as const)
      tx.run(
        "INSERT INTO manager_schedules(id,actor_kind,actor_id,name,timing,ticket,next_at) VALUES(?,'chief','chief',?,'{}',?,?)",
        [name, name, ticket, next_at],
      );
    seed_card(tx, HOME_MACHINE_ID, 'claude', { available_models: [] }, new Date(), work);
    seed_card(tx, HOME_MACHINE_ID, 'claude', { available_models: [] }, new Date(), team);
  });
  agent('on-work', work, 'ticket', running.id);
  agent('reviews', work, 'reviewer', `${reviewed.id}/needs_implementation/x`);
  agent('on-team', team, 'ticket', reviewed.id);
  expect(use(work)).toEqual({
    running_agents: [{ title: 'Prune the roses' }, { title: 'Review of Paint the fence' }],
    managers: [{ title: 'Garden' }],
    open_ticket_count: 2,
    schedule_count: 2,
    reviewing_agent_count: 1,
    new_default_choices: [
      { account_id: 'claude', name: 'Personal' },
      { account_id: team, name: 'Team' },
    ],
    can_sign_out: true,
  });

  // A repair Reviewer has no entry in the review plan until the command fails.
  const workflow = {
    ...idle.workflow,
    stages: idle.workflow.stages.map((stage) =>
      stage.id !== idle.stage
        ? stage
        : {
            ...stage,
            ownership_mode: 'command',
            command: {
              text: 'check',
              time_limit_seconds: 30,
              secret_names: [],
              safe_to_rerun: false,
            },
            after_fail: [
              {
                id: 'needs_repair',
                label: 'Repair',
                gating_field: 'repair',
                is_terminal: false,
                ownership_mode: 'worker',
                instructions: '',
                reviewer: reviewer(work).id,
              },
            ],
          },
    ),
  };
  const savedWorkflow = JSON.stringify(workflow);
  const checks = create(database, { title: 'Check the fence' });
  const saveChecks = (stage: string) =>
    database.write((tx) =>
      tx.run('UPDATE tickets SET workflow_json=?, stage=? WHERE id=?', [
        savedWorkflow,
        stage,
        checks.id,
      ]),
    );
  for (const stage of ['needs_implementation', 'done']) {
    saveChecks(stage);
    expect(use(work).reviewing_agent_count).toBe(1);
  }
  saveChecks(checks.stage);
  const open = use(work).reviewing_agent_count;
  expect.soft(open, 'open Worker').toBe(2);

  // The reviewed Worker and two active schedules already count for Work.
  database.write((tx) => {
    tx.run('UPDATE tickets SET workflow_json=? WHERE id=?', [savedWorkflow, reviewed.id]);
    tx.run("UPDATE manager_schedules SET ticket=json_set(ticket,'$.workflow',json(?))", [
      savedWorkflow,
    ]);
  });
  expect(use(work).reviewing_agent_count).toBe(open);
  expect.soft(use(work).schedule_count, 'active schedule with only a repair Reviewer').toBe(3);
  database.write((tx) =>
    tx.run(
      "UPDATE worker_types SET definition_json=json_set(definition_json,'$.stages',json_extract(?,'$.stages')) WHERE worker_type='coding'",
      [savedWorkflow],
    ),
  );
  expect.soft(use(work).reviewing_agent_count - open, 'saved Worker type').toBe(1);

  remove(work, team);
  // The answer of the first call can be lost, so the same call comes again.
  remove(work, team);
  expect(defaults('claude')).toEqual([team]);
  const { decision } = decide_after_fail(read(database, checks.id), 'Check failed')!;
  const repair = decision.stage_reviewers[decision.stage]!;
  expect(repair).toEqual(reviewer(work));
  const choice = agentReviewerChoice(repair.id)!;
  expect(
    database.read((sql) =>
      account_for_start(sql, {
        program: choice.backend_key,
        account_id: choice.account_id ?? null,
      }),
    ),
  ).toEqual({ refusal: 'The account "Work" was removed.' });
  expect(defaults('codex')).toEqual(['codex']);
  expect(
    database.read((sql) => account_for_start(sql, { program: 'claude', account_id: work })),
  ).toEqual({ refusal: 'The account "Work" was removed.' });
  expect(agent_stops.mock.calls).toEqual(
    ['on-work', 'reviews'].map((id) => [id, { reason: 'account_removed', principal: OWNER }]),
  );
  expect(
    database.read((sql) => ({
      revoked: sql.all(
        'SELECT child_id FROM executor_child_assignments WHERE revoked_at_ms IS NOT NULL ORDER BY child_id',
      ),
      tokens: sql.all('SELECT conversation_id FROM agent_launch_tokens'),
    })),
  ).toEqual({
    revoked: [{ child_id: 'on-work' }, { child_id: 'reviews' }],
    tokens: [{ conversation_id: 'on-team' }],
  });

  // A start that passed the check of the account before the removal is saved only now.
  database.write((tx) => tx.run("DELETE FROM machine_runs WHERE conversation_id='on-work'"));
  const start = (id: string) =>
    new ExecutorStore(database, HOME_MACHINE_ID).register_child(
      { executor_incarnation: MACHINE, child_id: `late-${id}`, conversation_id: id },
      'ticket',
      running.id,
      2,
    );
  expect(() => start('on-work')).toThrow('The account "Work" was removed.');
  expect(
    database.read((sql) => sql.all("SELECT * FROM machine_runs WHERE conversation_id='on-work'")),
  ).toEqual([]);

  // A read that began before the removal ends now.
  const late = { machine_id: HOME_MACHINE_ID, backend_key: 'claude', account_id: work };
  database.write((tx) => {
    seed_card(tx, HOME_MACHINE_ID, 'claude', { available_models: [] }, new Date(), work);
    keep_allowance(tx, late, {
      outcome: 'failed',
      detail: 'Too late.',
      observed_at: null,
      windows: [],
      account: undefined,
    });
  });
  expect(
    database.read((sql) =>
      ['machine_backend_snapshots', 'machine_backend_state'].flatMap((table) =>
        sql.all(`SELECT account_id FROM ${table} WHERE account_id<>backend_key`),
      ),
    ),
  ).toEqual([{ account_id: team }]);

  // The machine deletes what this answer names. The name of a folder alone is not enough.
  const named = (program: string, account_id: string) => ({ program, account_id });
  expect(
    database.read((sql) =>
      removed_accounts(sql, [
        named('claude', work),
        named('codex', work),
        named('claude', team),
        named('claude', 'claude'),
        named('claude', ''),
        named('claude', 'acc_unknown'),
        named('', gone),
      ]),
    ),
  ).toEqual([named('claude', work)]);

  // A machine says how it ended. It says it again when the answer of home was lost.
  const report = (outcome: Partial<AgentAccountFolder>, account_id = work) => {
    for (let time = 0; time < 2; time++)
      database.write((tx) =>
        keep_removal_reports(
          tx,
          ORIGINAL_MAC_MACHINE_ID,
          [{ program: 'claude', account_id, ...outcome }],
          now,
        ),
      );
  };
  const notices = () => database.read(list_removal_notices);
  const { name: mac } = database.read((sql) => read_machine(sql, ORIGINAL_MAC_MACHINE_ID));
  report({});
  report({ outcome: 'sign_out_failed' }, team);
  report({ outcome: 'sign_out_failed' }, 'acc_unknown');
  report({ outcome: 'deleted' });
  expect(notices()).toEqual([]);
  report({ stays_because: 'It has no right to do it.' });
  expect(notices()).toMatchObject([
    { text: expect.stringMatching(/is still on .+ It has no right to do it\.$/) },
  ]);
  // Another reason opens a closed notice again. The number of the other folders is no reason.
  const close_all = () => {
    for (const { notice_id } of notices())
      database.write((tx) => close_removal_notice(tx, notice_id, now));
  };
  close_all();
  report({ stays_because: 'It has no right to do it.' });
  expect(notices()).toEqual([]);
  report({ stays_because: 'This work is only there: /garden: a stash.' });
  expect(notices()).toMatchObject([{ text: expect.stringMatching(/\/garden: a stash\.$/) }]);
  close_all();
  report({ stays_because: 'This work is only there: /garden: a stash. And 2 more.' });
  expect(notices()).toEqual([]);
  // Unsaved work holds the folder, and the login is already gone without its sign-out.
  report({ stays_because: 'This work is only there: /pond: a stash.', outcome: 'sign_out_failed' });
  expect(notices()).toMatchObject([
    { text: expect.stringMatching(/\/pond: a stash\.$/) },
    { text: expect.stringContaining('did not sign it out') },
  ]);
  report({ outcome: 'sign_out_failed' });
  expect(notices()).toEqual([
    {
      notice_id: expect.any(String),
      program: 'claude',
      account_name: 'Work',
      machine_name: mac,
      text: `The login of "Work" is deleted on ${mac}, but the machine did not sign it out. If no other account uses this login, end the session on the provider's website. An entry can stay in the Keychain of the Mac.`,
    },
  ]);
  const { notice_id } = notices()[0]!;
  for (let time = 0; time < 2; time++)
    database.write((tx) => close_removal_notice(tx, notice_id, now));
  report({ outcome: 'sign_out_failed' });
  expect(notices()).toEqual([]);
  // Home promised no sign-out for this program, so a folder that went without one is no news.
  const pi = database.write((tx) =>
    add_account(tx, { program: 'pi_coding_agent', name: 'Pi', now }),
  ).account_id;
  remove(pi);
  database.write((tx) =>
    keep_removal_reports(
      tx,
      ORIGINAL_MAC_MACHINE_ID,
      [{ program: 'pi_coding_agent', account_id: pi, outcome: 'sign_out_failed' }],
      now,
    ),
  );
  expect(notices()).toEqual([]);

  // With one account left, there is nothing to choose.
  remove(team);
  expect(defaults('claude')).toEqual(['claude']);
});
