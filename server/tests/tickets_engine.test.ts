import { seed_card } from '../conversation/account_readings/fixture.ts';
import { write_create_ticket } from '../tickets/routes.ts';
import { claim_notice_submission } from '../needs/data.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import {
  bind_model_source,
  discover_model,
  require_usable_model,
  save_machine_model_list,
  write_model_enablement,
} from '../conversation/backend_state.ts';
import { InMemoryConversationSystem } from '../conversation/in_memory_conversation_system.ts';
import { text_message_content } from '../conversation/message_content.ts';
import { Deferred } from '../core/deferred.ts';
import { TicketModelSnapshots } from '../conversation/snapshot/testing/ticket_models.ts';
import { seed_machine_lease } from '../machines/fixture.ts';
import { expect, test, vi, afterEach } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { link_ticket_conversation } from '../tickets/testing/conversation_link.ts';
import { ticket_json } from '../tickets/views.ts';
import type { Ticket } from '../tickets/contracts.ts';
import {
  compose_worker_step_prompt,
  mid_step_memory_loss_prompt,
} from '../runtime/logic/worker_step_prompt.ts';
import { TicketWorkspaceResources } from '../tickets/resource_versions.ts';
import { save as save_schedule, schedule } from '../schedules/data.ts';
import { run_due } from '../schedules/clock.ts';
import { CHIEF, OWNER, type Principal } from '../core/contracts.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { register_machine } from '../machines/executor_credentials.ts';
import {
  send_to_agent_conversation,
  send_to_ticket_conversation,
  worker_resolve,
} from '../runtime/conversation_start.ts';
import { resolve_manager_conversation_start } from '../runtime/logic/conversation_start_resolution.ts';
import { admitCommand } from '../core/authority/intake.ts';
import * as data from '../tickets/data/index.ts';
import { apply } from '../tickets/core/apply.ts';
import { record_ticket_integrity } from '../tickets/core/integrity.ts';
import * as step_attempts from '../tickets/data/step_attempts.ts';
import * as blocks from '../tickets/data/blocks.ts';
import {
  fixture,
  create,
  edit,
  propose,
  accept,
  advance,
  read,
  row,
  start_step,
  now,
  worker,
  manager,
} from './ticket_fixture.ts';
afterEach(() => vi.restoreAllMocks());
// Risk: create or rename accepts a long title, or an older title blocks unrelated edits.
// The shared SQLite writer tests did not cover the title word limit or legacy titles.
test('Ticket titles allow at most six space-separated words without blocking legacy edits', () => {
  const db = fixture();
  const six = 'One  two three four five six';
  const seven = 'One two three four five six seven';
  const error = 'A Worker title must have at most 6 words.';
  expect(() => create(db, { title: seven })).toThrow(error);
  let ticket = create(db, { title: six });
  expect(() => edit(db, ticket, { title: seven })).toThrow(error);
  db.write((tx) => tx.run('UPDATE tickets SET title=? WHERE id=?', [seven, ticket.id]));
  ticket = read(db, ticket.id);
  ticket = edit(db, ticket, { recap: 'A new recap.' });
  expect(ticket.title).toBe(seven);
  expect(edit(db, ticket, { title: seven, recap: 'Another recap.' }).title).toBe(seven);
  expect(edit(db, ticket, { title: six }).title).toBe(six);
});
// Risk: an edit near the top of the Brief is lost before Implementation, even when the last line
// stays the same.
test('the Worker prompt keeps the starting branch and reads the entire current Brief', () => {
  const db = fixture();
  let ticket = create(db, { starting_branch: 'feature/shared' });
  expect(read(db, ticket.id).starting_branch).toBe('feature/shared');
  expect(() => edit(db, ticket, { starting_branch: '-bad' })).toThrow();
  ticket = advance(db, ticket, 'needs_implementation');
  const prompt = (brief: string) => {
    ticket = edit(db, ticket, {
      field_values: { brief },
      replaced_field_values: { brief: ticket.field_values.brief },
    });
    return compose_worker_step_prompt(ticket, { worker_type_definition: ticket.workflow })
      .model_text;
  };
  const brief = 'New limit at the top.\n' + 'Keep this.\n'.repeat(500) + 'Original last line.';
  const current = prompt(brief);
  expect(current).toContain('Target it for the pull request');
  expect(current).toContain(brief);
  const large = prompt(brief.repeat(5));
  expect(large).toContain('staff ticket show brief');
  expect(large).not.toContain('Original last line.');
  expect(mid_step_memory_loss_prompt(ticket)).toContain('panels-worker-coding');
  ticket = edit(db, ticket, { starting_branch: null });
  expect(read(db, ticket.id).starting_branch).toBeNull();
});
// An old Ticket must still load and direct its Worker to a field that exists.
test('a saved workflow without Brief stays readable but cannot start a new Ticket', () => {
  const db = fixture();
  const ticket = create(db, { brief: '', settle_kickoff: false });
  const workflow = {
    ...ticket.workflow,
    specialist_skill: null,
    fields: ticket.workflow.fields.slice(1),
    stages: ticket.workflow.stages.slice(1),
  };
  expect(() => create(db, { workflow, brief: '', settle_kickoff: false })).toThrow(/Brief.*first/);
  const initial = workflow.stages[0].id;
  db.write((tx) =>
    tx.run(
      "UPDATE tickets SET workflow_json=?, stage=?, ceiling=?,stage_reviewers=json_remove(stage_reviewers,'$.needs_brief') WHERE id=?",
      [JSON.stringify(workflow), initial, initial, ticket.id],
    ),
  );
  const saved = read(db, ticket.id);
  expect(saved.workflow).toEqual(workflow);
  const added = { before: 'needs_consequences', label: 'Security check' };
  expect(edit(db, saved, { add_stages: [added] }).workflow.stages).toHaveLength(
    workflow.stages.length + 1,
  );
  const brief = { id: 'needs_brief', label: 'Brief', before: 'needs_consequences' };
  expect(() => edit(db, saved, { add_stages: [brief] })).toThrow(/Brief.*first/);
  const opener = compose_worker_step_prompt(saved, { worker_type_definition: saved.workflow });
  expect(opener.model_text).toContain('Read your Ticket first: staff ticket show workflow');
  expect(mid_step_memory_loss_prompt(saved)).toContain(
    'Re-read your Ticket with staff ticket show workflow',
  );
});
// Risk: After an auto-accept, a proposal landed in the next Stage and a Ticket skipped its work.
test('a proposal for a Stage the Ticket has left is refused and files nothing', () => {
  const db = fixture();
  const t = create(db);
  const file = (expected_stage: string | null, id = t.id) =>
    db.write((tx) =>
      data.file_proposal_with_stage(tx, id, {
        body: 'Text',
        principal: worker(id),
        now,
        expected_stage,
      }),
    );
  expect(() => file('needs_consequences')).toThrow(/Ticket is at Stage .*not needs_consequences/);
  expect(() => file('consequences')).toThrow(/Ticket is at Stage .*not consequences/);
  expect(read(db, t.id).pending_proposal).toBeNull();
  expect(file(t.stage).filed_stage).toBe(t.stage);
  const current = read(db, t.id);
  const field = current.workflow.stages.find((stage) => stage.id === current.stage)!.gating_field;
  expect(file(field).filed_stage).toBe(current.stage);
  // This field has the ID of the Stage before it, so the name means the Stage the Ticket has left.
  const workflow = JSON.parse(
    JSON.stringify(t.workflow).replaceAll('"what_changes"', '"needs_brief"'),
  );
  const custom = create(db, { workflow: { ...workflow, specialist_skill: null } });
  expect(custom.stage).toBe('needs_what_changes');
  expect(() => file('needs_brief', custom.id)).toThrow(/not needs_brief/);
  expect(read(db, custom.id).pending_proposal).toBeNull();
});

test('only an accepted Brief changes the title supplied with approval, even on replay', () => {
  const db = fixture();
  const original = create(db, { brief: 'proposed note', settle_kickoff: false });
  const t = edit(db, original, { title: 'Independent title' });
  expect(t.pending_proposal).toEqual(original.pending_proposal);
  expect(t.stage).toBe('needs_brief');
  const approve = (id: string, next_ceiling: string, kickoff_title = 'Approved title') =>
    db.write((tx) =>
      apply(
        tx,
        'decide',
        t.id,
        id,
        {
          decision: 'approve',
          field: 'brief',
          proposal_id: t.proposal_id,
          next_holder: OWNER,
          next_ceiling,
          kickoff_title,
        },
        OWNER,
        now,
      ),
    );
  expect(approve('bad-ceiling', 'unknown').receipt?.error?.code).toBe('scope_invalid');
  expect(approve('bad-title', 'none', 'x'.repeat(201)).receipt?.error?.code).toBe('title_too_long');
  expect(read(db, t.id)).toEqual(t);
  const result = approve('accepted', 'none');
  const approved = read(db, t.id);
  expect(approved).toMatchObject({
    stage: 'needs_what_changes',
    ticket_status: 'empty',
    title: 'Approved title',
    pending_proposal: null,
    field_values: { brief: 'proposed note' },
  });
  const renamed = edit(db, approved, { title: 'Later title' });
  expect(approve('accepted', 'none')).toEqual(result);
  expect(read(db, t.id)).toEqual(renamed);
  expect(() => approve('accepted', 'none', 'Different title')).toThrow('different content');
});
test('a07_closeout_routing', () => {
  const db = fixture();
  let t1 = edit(db, create(db), { ceiling: 'needs_consequences' });
  for (const body of ['a', 'i']) t1 = propose(db, t1, body);
  expect(t1.stage).toBe('needs_consequences');
  t1 = propose(db, t1, 'c');
  expect(t1.stage).toBe('needs_consequences');
  expect(t1.pending_proposal).not.toBeNull();
  expect(t1.field_values.consequences).toBeUndefined();
  t1 = accept(db, t1, 'consequences');
  expect(t1.stage).toBe('done');
  expect(t1.field_values.consequences).toBe('c');
  expect(t1.ceiling).toBe('done');
  expect(edit(db, create(db), { ceiling: 'done' }).ceiling).toBe('done');
  let t3 = edit(db, create(db), { ceiling: 'needs_implementation' });
  t3 = propose(db, t3, 'a');
  expect(t3.stage).toBe('needs_implementation');
  t3 = propose(db, t3, 'i');
  expect(t3.stage).toBe('needs_implementation');
  expect(t3.pending_proposal).not.toBeNull();
  t3 = accept(db, t3, 'implementation', 'done');
  expect(t3.stage).toBe('needs_consequences');
  expect(t3.ceiling).toBe('done');
  const step = (reviewer: Principal | null, look: object = {}) => {
    const stages = t3.workflow.stages.map((s) => (s.id === t3.stage ? { ...s, ...look } : s));
    const workflow = { ...t3.workflow, stages };
    const stage_reviewers = { ...t3.stage_reviewers, [t3.stage]: reviewer };
    return compose_worker_step_prompt(
      { ...t3, workflow, stage_reviewers },
      { worker_type_definition: workflow },
    ).model_text;
  };
  expect(step(null)).toContain('Regular Staff accepts the proposal automatically.');
  // Without an explicit design, the prompt depends on the Reviewer and the stage parts.
  const asks = 'Write this proposal as text first';
  const structure = [{ id: 'words', kind: 'text', label: 'Words', guidance: 'All.' }];
  expect(step(OWNER)).toContain(asks);
  expect(step(null)).not.toContain(asks);
  expect(step({ kind: 'manager', id: 'm_1' })).not.toContain(asks);
  expect(step(OWNER, { structure })).not.toContain(asks);
  expect(step(null, { structure, design: { by: 'worker' } })).toContain(asks);
  t3 = propose(db, t3, 'c');
  expect(t3.stage).toBe('done');
  expect(t3.pending_proposal).toBeNull();
});
test('a36_onward_scope', () => {
  const db = fixture();
  let t = propose(db, create(db), 'body');
  expect(t.pending_proposal).not.toBeNull();
  const before = row(db, t.id);
  for (const [ceiling, code] of [
    [null, 'scope_missing'],
    ['needs_what_changes', 'scope_invalid'],
    ['needs_nothing', 'scope_invalid'],
  ] as const) {
    expect(() => accept(db, t, 'what_changes', ceiling)).toThrow(expect.objectContaining({ code }));
    expect(row(db, t.id)).toEqual(before);
  }
  expect(read(db, t.id)).toMatchObject({
    stage: 'needs_what_changes',
    ceiling: 'needs_what_changes',
    pending_proposal: { body: 'body' },
  });
  expect(read(db, t.id).field_values.what_changes).toBeUndefined();
  expect(() =>
    db.read((sql) =>
      admitCommand(
        sql,
        worker(t.id),
        'POST',
        '/api/tickets/{ticket_id}/accept/{field}',
        { ticket_id: t.id, field: 'what_changes' },
        {},
      ),
    ),
  ).toThrow(expect.objectContaining({ code: 'agent_forbidden' }));
  expect(row(db, t.id)).toEqual(before);
  t = accept(db, t, 'what_changes');
  expect(t.stage).toBe('needs_implementation');
  expect(t.ceiling).toBe('needs_implementation');
  t = propose(db, t, 'x');
  expect(t.stage).toBe('needs_implementation');
  expect(t.ticket_status).toBe('awaiting_approval');
  const boss = { kind: 'chief', id: 'chief' } as const;
  const plan = {
    needs_brief: null,
    needs_what_changes: OWNER,
    needs_implementation: boss,
    needs_consequences: OWNER,
  };
  const make = (stage_reviewers: data.CreationOptions['stage_reviewers']) =>
    create(db, { stage_reviewers, settle_kickoff: false });
  expect(() => make({ ...plan, done: null })).toThrow(/unfinished/);
  expect(() =>
    make({
      ...plan,
      needs_what_changes: null,
      needs_implementation: null,
      needs_consequences: null,
    }),
  ).toThrow(/Done|done/);
  expect(() =>
    make({ ...plan, needs_implementation: { kind: 'manager', id: 'foreign' } }),
  ).toThrow();
  let t2 = propose(db, make(plan), 'body');
  t2 = accept(db, t2, 'what_changes', 'needs_implementation', boss);
  expect(t2.ceiling_holder).toEqual(boss);
  expect(t2.stage_reviewers).toEqual({ needs_implementation: boss, needs_consequences: OWNER });
  t2 = propose(db, t2, 'draft');
  expect(t2.pending_proposal).not.toBeNull();
  expect(t2.stage).toBe('needs_implementation');
  // The Worker type sets who reviews, until the creator names someone.
  const saved_preset = {
    ...t.workflow,
    stages: t.workflow.stages.map((s) =>
      s.id === 'needs_implementation' ? { ...s, reviewer: 'none' as const } : s,
    ),
  };
  const reviewed_by = (
    principal: data.CreationOptions['principal'],
    stated_holder?: typeof principal,
  ) =>
    db.read((sql) =>
      data.resolve_ticket_creation_context(sql, {
        title: 'Typed',
        brief: 'Do it.',
        worker_type: 'coding',
        saved_preset,
        principal,
        stated_holder,
        now,
        title_max_chars: 80,
      }),
    ).plan;
  const all = (p: typeof OWNER | typeof boss) => ({
    needs_brief: p,
    needs_what_changes: p,
    needs_implementation: p,
    needs_consequences: p,
  });
  expect(reviewed_by(OWNER)).toEqual({ ...all(OWNER), needs_implementation: null });
  expect(reviewed_by(OWNER, boss)).toEqual(all(boss));
  // A Worker must name who reviews its Brief, so that is no choice for the later stages.
  expect(reviewed_by({ kind: 'ticket', id: t.id }, boss)).toEqual({
    ...all(boss),
    needs_implementation: null,
  });
  let planned = propose(db, make(plan), 'Change');
  expect(() => edit(db, planned, { stage_reviewers: { needs_what_changes: null } })).toThrow(
    /pending/,
  );
  const stages = (t: Ticket) => t.workflow.stages.map((s) => s.id.replace('needs_', '')).join(' ');
  const note = { before: 'done', label: 'Release note', instructions: 'Write it.' };
  // The review of the User moves on, over the review of The Boss, and never disappears.
  const at_brief = { ...plan, needs_brief: OWNER };
  const dropped = edit(db, make(at_brief), {
    remove_stages: ['needs_what_changes'],
    add_stages: [note],
    stage_reviewers: { needs_what_changes: null },
    expected_stage_reviewers: at_brief,
  });
  expect(stages(dropped)).toBe('brief implementation consequences release_note done');
  expect(dropped.workflow.fields.map((f) => f.id)).toEqual([
    'brief',
    'implementation',
    'consequences',
    'release_note',
  ]);
  expect(dropped.stage_reviewers).toEqual({
    needs_brief: OWNER,
    needs_implementation: OWNER,
    needs_consequences: OWNER,
    needs_release_note: boss,
  });
  // It stays through a plain approval, and a new stage in the same place can take it.
  let swapped = edit(db, make(at_brief), {
    remove_stages: ['needs_what_changes'],
    add_stages: [{ before: 'needs_implementation', label: 'Sketch', reviewer: OWNER }],
  });
  swapped = accept(db, swapped, 'brief', null, null);
  expect(swapped).toMatchObject({
    stage: 'needs_sketch',
    stage_reviewers: { needs_sketch: OWNER, needs_implementation: boss, needs_consequences: OWNER },
  });
  // With no stage left ahead, the review comes to the current stage, also under a proposal.
  const last = edit(db, planned, {
    remove_stages: ['needs_implementation', 'needs_consequences'],
  });
  expect(last).toMatchObject({
    stage_reviewers: { needs_what_changes: OWNER },
    ceiling: last.stage,
  });
  expect(accept(db, last, 'what_changes', null, null).stage).toBe('done');
  planned = propose(db, make(plan), 'Change');
  // A move gives only the place. The stage keeps its Reviewer, its command and its instructions.
  const command = {
    text: 'npm test',
    time_limit_seconds: 9,
    secret_names: [],
    safe_to_rerun: true,
  };
  const checks = { before: 'done', label: 'Checks', ownership_mode: 'command', command };
  let moved = edit(db, make(plan), { add_stages: [{ ...checks, reviewer: OWNER }] });
  const kept = moved.workflow.stages.at(-2);
  moved = edit(db, moved, {
    remove_stages: ['needs_checks'],
    add_stages: [{ before: 'needs_consequences', id: 'needs_checks' }],
  });
  expect(stages(moved)).toBe('brief what_changes implementation checks consequences done');
  expect(moved.workflow.stages[3]).toEqual(kept);
  expect(moved.stage_reviewers.needs_checks).toEqual(OWNER);
  moved = edit(db, moved, {
    remove_stages: ['needs_checks'],
    add_stages: [{ before: 'done', id: 'needs_checks', ownership_mode: 'worker' }],
  });
  expect(moved.workflow.stages.at(-2)).not.toHaveProperty('command');
  // A move that changes which review is next. The field name of a stage names the same stage.
  const turned = edit(
    db,
    make({
      ...plan,
      needs_what_changes: null,
      needs_implementation: OWNER,
      needs_consequences: boss,
    }),
    {
      remove_stages: ['implementation'],
      add_stages: [{ before: 'done', id: 'implementation' }],
    },
  );
  expect(turned).toMatchObject({
    ceiling: 'needs_consequences',
    ceiling_holder: boss,
    stage_reviewers: { needs_consequences: boss, needs_implementation: OWNER },
  });
  expect(stages(turned)).toBe('brief what_changes consequences implementation done');
  // The same label is the same stage, so it is not emptied.
  const relabeled = edit(db, turned, {
    remove_stages: ['needs_implementation'],
    add_stages: [{ before: 'needs_consequences', label: 'Implementation' }],
  });
  expect(relabeled.workflow.stages[2]).toEqual(turned.workflow.stages[3]);
  // A second change while the note is on its way stays untold.
  db.write((tx) => {
    tx.run(
      "INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,latest_sequence,identity_environment_variables,created_at) VALUES('told','codex','/w','full',0,'[]',0)",
    );
    link_ticket_conversation(tx, moved.id, 'told', now);
  });
  const known = () => db.read((sql) => data.read_known_stages(sql, 'told')?.known.map((s) => s.id));
  const tell = (told: string) =>
    db.write((tx) => apply(tx, 'stages_told', moved.id, { conversation_id: 'told', told, now }));
  expect(known()).toBeUndefined();
  const first = edit(db, moved, { add_stages: [note] });
  expect(known()).not.toContain('needs_release_note');
  const second = edit(db, first, { remove_stages: ['needs_consequences'] });
  tell(data.stages_for_worker(first.workflow));
  expect(known()).toContain('needs_consequences');
  tell(data.stages_for_worker(second.workflow));
  expect(known()).toBeUndefined();
  // One refusal names each wrong stage, and changes nothing.
  const unchanged = read(db, planned.id);
  expect(() =>
    edit(db, planned, {
      title: 'Not saved',
      remove_stages: ['needs_brief', 'needs_what_changes', 'nothing', 'done'],
      add_stages: [
        { ...note, before: 'needs_what_changes' },
        { ...checks, command: undefined },
        { ...note, reviewer: { kind: 'manager', id: 'foreign' } },
      ],
    }),
  ).toThrow(
    /7 problems:(.|\n)*needs_brief is finished(.|\n)*needs_what_changes is the current stage(.|\n)*nothing(.|\n)*done always stays(.|\n)*add_stages\[0\] \(Release note\)(.|\n)*add_stages\[1\] \(Checks\)(.|\n)*add_stages\[2\](.|\n)*Now: Brief → \[What Changes\] → Implementation/,
  );
  expect(() => edit(db, planned, { add_stages: [{ ...note, label: 'Brief' }] })).toThrow(
    /duplicate stage id/,
  );
  expect(() =>
    edit(db, planned, { remove_stages: ['needs_consequences'], expected_stage_reviewers: {} }),
  ).toThrow(/plan changed/);
  expect(read(db, planned.id)).toEqual(unchanged);
  const old = planned;
  planned = edit(db, planned, { stage_reviewers: { needs_implementation: null } });
  expect(planned.proposal_id).toBe(old.proposal_id);
  expect(() =>
    edit(db, planned, {
      stage_reviewers: { needs_implementation: boss },
      expected_stage_reviewers: old.stage_reviewers,
    }),
  ).toThrow(/plan changed/);
  const approve = (op: string, extra = {}) =>
    db.write(
      (tx) =>
        apply(
          tx,
          'decide',
          planned.id,
          op,
          {
            decision: 'approve',
            proposal_id: planned.proposal_id,
            field: 'what_changes',
            ...extra,
          },
          OWNER,
          now,
        ).receipt,
    );
  expect(
    approve('stale', {
      expected_stage_reviewers: old.stage_reviewers,
      next_ceiling: 'done',
      next_holder: OWNER,
    })?.outcome,
  ).toBe('refused');
  expect(approve('keep')?.outcome).toBe('applied');
  planned = read(db, planned.id);
  expect(planned.stage_reviewers).toEqual({
    needs_implementation: null,
    needs_consequences: OWNER,
  });
  planned = propose(db, planned, 'Built');
  expect(planned.stage).toBe('needs_consequences');
  expect(propose(db, planned, 'Report').pending_proposal?.body).toBe('Report');
  // The same Reviewers in a new order can make an offline Approve skip Checks.
  planned = propose(db, second, 'Change');
  const reordered = edit(db, planned, {
    remove_stages: ['needs_checks'],
    add_stages: [{ before: 'needs_implementation', id: 'needs_checks' }],
  });
  expect(
    approve('offline', {
      expected_stage_reviewers: planned.stage_reviewers,
      next_ceiling: 'needs_implementation',
      next_holder: OWNER,
    })?.outcome,
  ).toBe('refused');
  expect(read(db, planned.id)).toMatchObject({
    pending_proposal: planned.pending_proposal,
    stage_reviewers: { needs_checks: OWNER },
  });
  expect(accept(db, reordered, 'what_changes', null, null).ceiling).toBe('needs_checks');
  let t3 = propose(db, create(db), 'body');
  t3 = accept(db, t3, 'what_changes', 'needs_consequences');
  expect(t3.ceiling).toBe('needs_consequences');
  t3 = propose(db, t3, 'a');
  expect(t3).toMatchObject({
    stage: 'needs_consequences',
    ceiling: 'needs_consequences',
    field_values: { implementation: 'a' },
    pending_proposal: null,
  });
  let early = propose(db, create(db), 'scope');
  early = accept(db, early, 'what_changes', 'done');
  expect(early.ceiling).toBe('done');
  early = propose(db, early, 'implementation');
  early = propose(db, early, 'consequences');
  expect(early).toMatchObject({ stage: 'done', pending_proposal: null });
  const t4 = advance(db, create(db));
  expect(t4.stage).toBe('done');
  expect(t4.ceiling).toBe('done');
  expect(() => edit(db, t4, { add_stages: [note] })).toThrow(/at its end/);
});
test('every_creation_blocker_holds_until_the_last_one_is_done', () => {
  const db = fixture(),
    blockers = Array.from({ length: 4 }, (_, i) => create(db, { title: `Blocker ${i}` })),
    t = create(db, {
      title: 'Blocked four times',
      settle_kickoff: false,
      stated_ceiling: 'needs_what_changes',
      blocked_by_ticket_ids: blockers.map((b) => b.id),
    });
  expect(t.ticket_status).toBe('blocked');
  expect(
    blockers.map((b) =>
      db.read((sql) =>
        sql
          .all<{ blocked_ticket_id: string }>(
            'SELECT blocked_ticket_id FROM ticket_blocks WHERE blocking_ticket_id=? ORDER BY blocked_ticket_id',
            [b.id],
          )
          .map((r) => r.blocked_ticket_id),
      ),
    ),
  ).toEqual(blockers.map(() => [t.id]));
  expect(start_step(db, t.id)).toBeNull();
  for (const index of [2, 0, 3]) {
    advance(db, blockers[index]!);
    expect(read(db, t.id).ticket_status).toBe('blocked');
    expect(start_step(db, t.id)).toBeNull();
  }
  advance(db, blockers[1]!);
  expect(start_step(db, t.id, now + 1)?.ticket_status).toBe('agent_owned');
});
test('a scheduled Ticket keeps the creation blocker ahead of its parked Brief', () => {
  const db = fixture(),
    blocker = create(db);
  const name = 'Orchard';
  const at = db.write((tx) =>
    save_schedule(
      tx,
      CHIEF,
      name,
      {
        daily: true,
        times: ['09:00'],
        zone: 'Europe/London',
        ticket: {
          title: 'Parked and blocked',
          brief: 'Pick pears.',
          worker_type: 'coding',
          ceiling_holder: OWNER,
          blocked_by_ticket_ids: [blocker.id],
        },
      },
      now,
      false,
    ),
  ).next_at!;
  const id = db.read((sql) => schedule(sql, CHIEF, name).id);
  // An edit at the due instant must commit the old Brief before it changes the schedule.
  const edited = db.write((tx) =>
    save_schedule(tx, CHIEF, name, { ticket: { brief: 'Pick apples.' } }, at, true),
  );
  expect.soft(edited.last_at).toBe(at);
  // A second pass can see the same slot before the first transaction commits.
  for (let i = 0; i < 2; i++) db.write((tx) => run_due(tx, id, at));
  const t = read(
    db,
    db.read((sql) => schedule(sql, CHIEF, name).last_ticket_id!),
  );
  expect(t.pending_proposal?.body).toBe('Pick pears.');
  expect(t.workflow.specialist_skill).toBe(blocker.workflow.specialist_skill);
  expect(t.employee_launch_model).toBe(blocker.employee_launch_model);
  expect(db.read((sql) => sql.get('SELECT COUNT(*) AS count FROM tickets'))).toEqual({ count: 2 });
  db.write((tx) => run_due(tx, id, at + 86400));
  expect(db.read((sql) => schedule(sql, CHIEF, name))).toMatchObject({
    result: 'skipped',
    last_ticket_id: t.id,
  });
  expect(t.stage).toBe('needs_brief');
  expect(t.pending_proposal).not.toBeNull();
  expect(t.ticket_status).toBe('blocked');
  expect(accept(db, t, 'brief', 'needs_what_changes').ticket_status).toBe('blocked');
  expect(start_step(db, t.id)).toBeNull();
});
test('a_failed_creation_block_rolls_the_whole_create_back', () => {
  const db = fixture(),
    first = create(db),
    second = create(db),
    count = db.read((sql) => sql.get<{ n: number }>('SELECT COUNT(*) n FROM tickets')!.n),
    write = blocks.add_ticket_block,
    written: string[] = [];
  vi.spyOn(blocks, 'add_ticket_block').mockImplementation((tx, blocking, blocked, time) => {
    written.push(blocking);
    if (written.length === 2) throw new Error('block write failed mid-create');
    write(tx, blocking, blocked, time);
  });
  expect(() =>
    create(db, {
      title: 'Never existed',
      settle_kickoff: false,
      stated_ceiling: 'needs_what_changes',
      blocked_by_ticket_ids: [first.id, second.id],
    }),
  ).toThrow('mid-create');
  expect(written).toEqual([first.id, second.id]);
  expect(db.read((sql) => sql.get<{ n: number }>('SELECT COUNT(*) n FROM tickets')!.n)).toBe(count);
  expect(
    db.read((sql) =>
      sql.all('SELECT blocked_ticket_id FROM ticket_blocks WHERE blocking_ticket_id=?', [first.id]),
    ),
  ).toEqual([]);
});
test('an_unsent_opener_does_not_end_a_newer_attempt', () => {
  const db = fixture(),
    t = create(db),
    claimed = start_step(db, t.id)!;
  expect(claimed).not.toBeNull();
  const not_sent = (time: number) =>
    db.write((tx) => step_attempts.opener_not_sent(tx, claimed.step_attempt!.attempt_id, time));
  not_sent(now);
  expect(read(db, t.id).step_attempt?.state).toBe('queued');
  const reclaimed = start_step(db, t.id, now + 5)!;
  expect(reclaimed.ticket_status).toBe(claimed.ticket_status);
  expect(reclaimed.step_attempt!.attempt_id).not.toBe(claimed.step_attempt!.attempt_id);
  not_sent(now + 6);
  expect(read(db, t.id).step_attempt).toEqual(reclaimed.step_attempt);
  expect(read(db, t.id).ticket_status).toBe('agent_owned');
});
test('auto_approval_old_data_and_multi_field_edit', () => {
  const db = fixture();
  let t = create(db, { stated_ceiling: 'needs_implementation', settle_kickoff: false });
  expect(t.field_approvals.brief!.method).toBe('auto_accept');
  t = propose(db, t, 'Changes');
  expect(t.field_approvals.what_changes).toMatchObject({
    principal: null,
    display_label: 'Auto-accepted',
  });
  const before = row(db, t.id);
  expect(() =>
    edit(db, t, { field_values: { brief: 'Changed', implementation: 'Not settled' } }),
  ).toThrow();
  expect(row(db, t.id)).toEqual(before);
  expect(() => edit(db, t, { field_values: { brief: 'Changed' } })).toThrow(
    'a field edit must send the text it replaces',
  );
  expect(() =>
    edit(db, t, {
      field_values: { brief: 'Changed' },
      replaced_field_values: { brief: 'Not what was read' },
    }),
  ).toThrow('the field changed since you read it');
  expect(row(db, t.id)).toEqual(before);
  const brief = t.field_values.brief!;
  t = edit(db, t, {
    field_values: { brief: 'Changed', what_changes: 'Changes' },
    replaced_field_values: { brief, what_changes: 'Changes' },
  });
  expect(t.field_approvals.brief!.method).toBe('unknown');
  expect(t.field_approvals.what_changes!.method).toBe('auto_accept');
  t = edit(db, t, {
    field_values: { what_changes: 'Changed', brief: 'Changed' },
    replaced_field_values: { what_changes: 'Changes', brief: 'Changed' },
  });
  expect(Object.values(t.field_approvals).every((a) => a.method === 'unknown')).toBe(true);
  db.write((tx) => tx.run("UPDATE tickets SET field_approvals='{}' WHERE id=?", [t.id]));
  const old = read(db, t.id);
  const receipts = JSON.stringify({
    brief: { method: 'explicit_accept', principal: OWNER, display_label: 'Approved by Owner' },
    what_changes: {
      method: 'explicit_accept',
      principal: CHIEF,
      display_label: 'Approved by Chief',
    },
  });
  db.write((tx) => tx.run('UPDATE tickets SET field_approvals=? WHERE id=?', [receipts, t.id]));
  expect(ticket_json(read(db, t.id)).field_approvals).toMatchObject({
    brief: { display_label: 'Approved by User' },
    what_changes: { display_label: 'Approved by The Boss' },
  });
  expect(Object.keys(old.field_approvals).sort()).toEqual(Object.keys(old.field_values).sort());
  expect(
    Object.values(old.field_approvals).every(
      (a) => a.display_label === 'Approval unknown' && a.principal === null,
    ),
  ).toBe(true);
});

// A scheduled launch must distinguish a saved model from a new choice, just like a direct Ticket.
async function check_scheduled_model(db: ReturnType<typeof fixture>) {
  const backend = parse_backend_instance_id('claude');
  const input = { title: 'Pears', brief: 'Count pears.', worker_type: 'coding' };
  const createSchedule = (name: string, ticket: Record<string, unknown>) =>
    db.write((tx) =>
      save_schedule(
        tx,
        CHIEF,
        name,
        { daily: true, times: ['13:00'], zone: 'UTC', ticket },
        now,
        false,
      ),
    );
  const change = (name: string, ticket: Record<string, unknown>) =>
    db.write((tx) => save_schedule(tx, CHIEF, name, { ticket }, now + 1, true));
  createSchedule('Default', input);
  const backendOnly = { employee_backend: 'claude' };
  const error = 'a choice of another backend has to name its model';
  expect(() =>
    db.write((tx) => write_create_ticket(tx, { ...input, ...backendOnly }, CHIEF, now)),
  ).toThrow(error);
  expect.soft(() => change('Default', backendOnly)).toThrow(error);
  expect(() =>
    createSchedule('Missing', { ...input, ...backendOnly, employee_launch_model: 'older-exact' }),
  ).toThrow('Choose an account for the scheduled Worker.');
  const saved = createSchedule('Fruit', {
    ...input,
    ...backendOnly,
    employee_account_id: backend,
    employee_launch_model: 'older-exact',
  });
  expect(saved.ticket!.input.employee_account_id).toBe('claude');
  expect(() =>
    change('Fruit', {
      stage_reviewers: {
        ...saved.ticket!.reviewers,
        needs_brief: { kind: 'agent', id: 'claude/sample/high' },
      },
    }),
  ).toThrow('Choose an account for claude.');
  const src = new TicketModelSnapshots();
  src.models = ['newer'];
  src.model = 'newer';
  const card = await src.snapshot(backend);
  db.write((tx) =>
    save_machine_model_list(tx, saved.ticket!.input.machine_id as string, card, card.backend_key),
  );
  expect.soft(() => change('Fruit', { title: 'Count fruit' })).not.toThrow();
  // A named model that the list omits is saved. Only its tool can say that it does not exist.
  change('Fruit', { employee_launch_model: 'missing' });
  change('Fruit', { employee_launch_model: 'older-exact' });
  const due = saved.next_at!;
  const row = () => db.read((sql) => schedule(sql, CHIEF, 'Fruit'));
  const id = row().id;
  db.write((tx) => run_due(tx, id, due));
  expect(row().result).toBe('created');
  const first = read(db, row().last_ticket_id!);
  expect(first.employee_launch_model).toBe('older-exact');
  expect(first.employee_account_id).toBe(saved.ticket!.input.employee_account_id);
  expect(first.title).toBe('Count fruit');
  db.write((tx) => {
    apply(tx, 'delete', first.id, { principal: OWNER, now: due });
    write_model_enablement(tx, backend, 'older-exact', false);
    run_due(tx, id, due + 86400);
  });
  expect(row().result).toBe('failed');
  const notice = db.write((tx) =>
    claim_notice_submission(tx, { kind: 'chief', id: 'chief' }, { now: due + 86401 }),
  );
  expect(notice?.message).toContain('“Fruit” failed');
  expect(notice?.message).toContain('is disabled.');
}

test('model checks reject disabled models and display names, and only a default asks the destination for its list', async () => {
  const db = fixture();
  await check_scheduled_model(db);
  const grant = db.write((tx) => register_machine(tx, 'Build host', 'linux'));
  db.write((tx) => seed_machine_lease(tx, grant.machine_id));
  const ticket = create(db, {
    machine_id: grant.machine_id,
    employee_launch_model: 'remote-model',
  });
  db.write((tx) => {
    for (const [machine_id, model_id] of [
      [ORIGINAL_MAC_MACHINE_ID, 'original-model'],
      [grant.machine_id, 'remote-model'],
    ])
      seed_card(tx, machine_id, 'codex', {
        models_complete: true,
        available_models: [{ model_id }],
      });
  });
  const options = { workspace_folder: '/synthetic' };
  expect(
    db.read((sql) =>
      require_usable_model(
        sql,
        parse_backend_instance_id('codex'),
        'original-model',
        grant.machine_id,
        null,
      ),
    ),
  ).toBeUndefined();
  expect(
    worker_resolve(
      db,
      ticket,
      { ...data.ticket_run_choice(ticket), model: 'remote-model' },
      options,
    ),
  ).toMatchObject({
    model: 'remote-model',
  });
  const system = new InMemoryConversationSystem();
  const unavailable = vi.fn(async () => {
    throw new Error('unexpected launch probe');
  });
  bind_model_source(db, () => ({ retained: () => null, snapshot: unavailable }));
  const send = (id: string, model?: string) =>
    send_to_ticket_conversation(system, db, id, text_message_content('new model'), {
      conversation_id: null,
      sender_label: 'test',
      now,
      pick: model ? { ...data.ticket_run_choice(ticket), model } : null,
    });
  const cold = create(db, { employee_launch_model: 'cold-model' });
  const first = await send(cold.id);
  expect(system.backend_model(first.conversation_id!)).toBe('cold-model');
  const picked = await send(ticket.id, 'original-model');
  expect(system.backend_model(picked.conversation_id!)).toBe('original-model');
  expect(unavailable).not.toHaveBeenCalled();
  // Only a default comes from the list. A named model needs no answer from the machine.
  const backend = parse_backend_instance_id('claude');
  const source = new TicketModelSnapshots();
  source.model = 'new-choice';
  const refresh = vi.fn(async () => {
    const card = { ...(await source.snapshot(backend)), models_complete: true };
    db.write((tx) => save_machine_model_list(tx, grant.machine_id, card, card.backend_key));
    return card;
  });
  bind_model_source(db, (machine) =>
    machine === grant.machine_id ? { retained: () => null, snapshot: refresh } : null,
  );
  const target = grant.machine_id;
  expect(await discover_model(db, target, backend, '', null)).toBe('');
  expect(refresh).not.toHaveBeenCalled();
  expect(await discover_model(db, target, backend, '', backend)).toBe('new-choice');
  expect(refresh).toHaveBeenLastCalledWith(backend, expect.objectContaining({ refresh: true }));
  refresh.mockClear();
  expect(await discover_model(db, target, backend, 'future-choice', null)).toBe('future-choice');
  expect(refresh).not.toHaveBeenCalled();
  const check = (name: string) =>
    db.read((sql) => require_usable_model(sql, backend, name, target, backend));
  check('previous');
  db.write((tx) =>
    tx.run('INSERT INTO backend_model_enablement VALUES(?,?,0)', ['claude', 'previous']),
  );
  // A list that omits the model must not undo its switch-off.
  await refresh();
  expect(() => check('previous')).toThrow('disabled');

  // A successful choice check does not prove that the first prompt can pass a stuck probe.
  const alias = 'opus';
  const exact = 'claude-opus-5-6';
  source.models = [alias, 'other'];
  const card = await source.snapshot(backend);
  db.write((tx) =>
    save_machine_model_list(
      tx,
      target,
      {
        ...card,
        default_model_id: exact,
        available_models: card.available_models.map((m) =>
          m.model_id === alias ? { ...m, display_name: 'Opus 5.6', resolved_model_id: exact } : m,
        ),
      },
      card.backend_key,
    ),
  );
  for (const label of ['Opus 5.6', 'Claude Opus 5.6'])
    expect(() => check(label)).toThrow(`${label} is a display name. Use opus.`);
  expect(() => check('future-choice')).not.toThrow();
  const launch = (saved: string, pick?: string) => {
    const t = create(db, {
      machine_id: target,
      employee_backend: backend,
      employee_launch_model: 'other',
    });
    db.write((tx) =>
      tx.run('UPDATE tickets SET employee_launch_model=? WHERE id=?', [saved, t.id]),
    );
    return send_to_ticket_conversation(system, db, t.id, text_message_content('opener'), {
      conversation_id: null,
      sender_label: 'test',
      now,
      pick: pick
        ? { backend_key: backend, account_id: backend, model: pick, reasoning_effort: null }
        : null,
    });
  };
  const probe = new Deferred<typeof card>();
  const snapshot = vi.fn(() => probe.promise);
  bind_model_source(db, () => ({ retained: () => null, snapshot }));
  const discovery = discover_model(db, target, backend, '', backend);
  expect(snapshot).toHaveBeenCalledOnce();
  snapshot.mockClear();
  const check_launches = async () => {
    for (const [saved, pick, expected] of [
      [alias, undefined, alias],
      [exact, undefined, exact],
      ['', undefined, alias],
      ['other', exact, exact],
    ] as const) {
      const delivery = launch(saved, pick);
      expect(snapshot).not.toHaveBeenCalled();
      const { conversation_id } = await delivery;
      expect(system.backend_model(conversation_id!)).toBe(expected);
      const writes = system.backend_prompt_writes(conversation_id!);
      expect(writes).toHaveLength(1);
      expect(writes[0]!.text).toMatch(/opener$/);
    }
  };
  await check_launches();
  const manager = resolve_manager_conversation_start({
    ...options,
    shared_workspace_folder: '',
    machine_id: target,
    manager_id: 'synthetic',
    choice: { backend_key: backend, account_id: backend, model: alias, reasoning_effort: null },
  });
  const result = await send_to_agent_conversation(
    system,
    db,
    'manager_synthetic',
    text_message_content('agent opener'),
    { ...manager, account_id: backend },
    { conversation_id: null, sender_label: 'test' },
  );
  expect(system.backend_model(result.conversation_id!)).toBe(alias);
  expect(system.backend_prompt_writes(result.conversation_id!)).toHaveLength(1);
  expect(snapshot).not.toHaveBeenCalled();
  probe.reject(new Error('probe rejected'));
  await expect(discovery).rejects.toThrow('probe rejected');
  await check_launches();
  snapshot.mockResolvedValue({
    ...card,
    models_complete: false,
    default_model_id: null,
    available_models: [],
  });
  await expect(discover_model(db, target, backend, '', backend)).resolves.toBe('');
  snapshot.mockClear();
  await check_launches();

  db.write((tx) => write_model_enablement(tx, backend, exact, false));
  await expect(launch(alias)).rejects.toThrow('disabled');
  await expect(launch('')).rejects.toThrow('disabled');
  await expect(launch('other', alias)).rejects.toThrow('disabled');
  db.write((tx) => {
    write_model_enablement(tx, backend, exact, true);
    write_model_enablement(tx, backend, alias, false);
  });
  await expect(launch(exact)).rejects.toThrow('disabled');
  db.write((tx) =>
    save_machine_model_list(tx, target, { ...card, default_model_id: null }, card.backend_key),
  );
  const unnamed = await launch('');
  expect(system.backend_model(unnamed.conversation_id!)).toBe('');
  expect(snapshot).not.toHaveBeenCalled();
});

// Risk: a Manager who names no Reviewer takes over a review that the plan gives to the User.
// Gap: simple stage tests omit that, and raw receipt replay after advancement.
test('an approval without a Reviewer keeps the planned one at each stage, and replays', () => {
  const db = fixture();
  const manager_id = manager(db, 'Reports');
  const supervisor = { kind: 'manager', id: manager_id } as const;
  let ticket!: Ticket;
  const decide = (operation_id: string, command: Record<string, unknown>) =>
    db.write((tx) =>
      apply(
        tx,
        'decide',
        ticket.id,
        operation_id,
        { decision: 'approve', ...command },
        supervisor,
        now,
      ),
    );
  // The planned Reviewer stays. If the plan names none, the present one does.
  for (const [planned, kept] of [
    [OWNER, OWNER],
    [null, supervisor],
  ] as const) {
    ticket = create(db, {
      manager_id,
      stage_reviewers: {
        needs_brief: null,
        needs_what_changes: supervisor,
        needs_implementation: planned,
        needs_consequences: OWNER,
      },
      settle_kickoff: false,
    });
    ticket = propose(db, ticket, 'Changes');
    decide(`keep-${ticket.id}`, {
      field: 'what_changes',
      proposal_id: ticket.proposal_id,
      next_ceiling: 'needs_implementation',
    });
    ticket = read(db, ticket.id);
    expect(ticket).toMatchObject({ stage: 'needs_implementation', ceiling_holder: kept });
  }
  ticket = propose(db, ticket, 'Implemented');
  const scope = {
    field: 'implementation',
    proposal_id: ticket.proposal_id,
    next_ceiling: 'needs_consequences',
  };
  const scoped = decide('final-scope-replay', scope);
  ticket = read(db, ticket.id);
  expect(ticket).toMatchObject({
    stage: 'needs_consequences',
    ceiling: 'needs_consequences',
    ceiling_holder: OWNER,
  });
  expect(decide('final-scope-replay', scope)).toEqual(scoped);
  expect(read(db, ticket.id).stage).toBe('needs_consequences');
  const prompt = compose_worker_step_prompt(ticket, { worker_type_definition: ticket.workflow });
  // A Worker can file a plan here and leave the merge undone.
  expect(prompt.model_text).toContain(
    "Do the work that this Stage's instructions ask for before you propose.",
  );
  ticket = propose(db, ticket, 'Verified consequences');
  const final = { field: 'consequences', proposal_id: ticket.proposal_id };
  const finished = decide('final-report-replay', final);
  ticket = read(db, ticket.id);
  expect(ticket).toMatchObject({
    stage: 'done',
    ceiling: 'done',
    ceiling_holder: OWNER,
    field_values: { consequences: 'Verified consequences' },
  });
  expect(decide('final-report-replay', final)).toEqual(finished);
  expect(read(db, ticket.id)).toEqual(ticket);
  const [brief, changes, implementation, consequences, done] = ticket.workflow.stages;
  const workflow = {
    ...ticket.workflow,
    specialist_skill: null,
    stages: [
      brief!,
      { ...consequences!, ownership_mode: 'user' as const },
      changes!,
      implementation!,
      done!,
    ],
  };
  expect(create(db, { workflow }).stage).toBe('needs_consequences');
});

// Risk: an opener's outcome arrives after a newer attempt started.
test('a late opener outcome changes only its own attempt and versions unresolved feedback', () => {
  const db = fixture();
  const ticket = create(db);
  const first = start_step(db, ticket.id)!;
  db.write((tx) => step_attempts.opener_not_sent(tx, first.step_attempt!.attempt_id, now));
  const newer = start_step(db, ticket.id)!;
  db.write((tx) =>
    step_attempts.settle_opener(tx, first.step_attempt!.attempt_id, { kind: 'uncertain' }, now),
  );
  expect(read(db, ticket.id).step_attempt).toEqual(newer.step_attempt);
  expect(read(db, ticket.id).step_attempt?.state).toBe('active');
  const resources = new TicketWorkspaceResources();
  const capture = () =>
    db.read((sql) => {
      const snapshot = resources.capture(
        sql,
        { raw: { rawHeaders: [] }, headers: {} } as unknown as FastifyRequest,
        `/api/tickets/${ticket.id}/workspace`,
      )!;
      return {
        revision: snapshot.revision,
        body: snapshot.read() as { unresolved_decision_feedback: unknown[] },
      };
    });
  const before = capture();
  const opener = db.read(
    (sql) =>
      sql.get<{ opener_message_id: string }>(
        'SELECT opener_message_id FROM ticket_step_attempts WHERE attempt_id=?',
        [newer.step_attempt!.attempt_id],
      )!.opener_message_id,
  );
  db.write((tx) => {
    step_attempts.opener_dispatched(tx, newer.step_attempt!.attempt_id, now);
    tx.run(
      "INSERT INTO messages(message_id,recipient_kind,recipient_id,conversation_id,target,payload,state,attempt_id) VALUES (?,'ticket',?,'conv_note','{}','{}','uncertain','attempt')",
      [opener, ticket.id],
    );
    step_attempts.settle_opener(tx, newer.step_attempt!.attempt_id, { kind: 'uncertain' }, now);
  });
  const unresolved = capture();
  expect(unresolved.revision).not.toEqual(before.revision);
  expect(unresolved.body.unresolved_decision_feedback).toEqual([
    // The page names who made the stuck decision, so it never calls it the reader's note.
    expect.objectContaining({
      status: 'uncertain',
      message: expect.any(String),
      decision: 'approve',
      field_label: 'Brief',
      decided_by: { kind: 'owner', id: 'owner' },
    }),
  ]);
  db.write((tx) => tx.run("UPDATE messages SET state='delivered' WHERE message_id=?", [opener]));
  const resolved = capture();
  expect(resolved.revision).not.toEqual(unresolved.revision);
  expect(resolved.body.unresolved_decision_feedback).toEqual([]);
});

test('a workflow without Consequences completes on final approval', () => {
  const db = fixture();
  const base = create(db).workflow;
  const workflow = {
    ...base,
    specialist_skill: null,
    fields: base.fields.filter((field) => field.id !== 'consequences'),
    stages: base.stages.filter((stage) => stage.gating_field !== 'consequences'),
  };
  let ticket = create(db, { workflow });
  ticket = advance(db, ticket, 'needs_implementation');
  ticket = propose(db, ticket, 'Complete');
  ticket = accept(db, ticket, 'implementation');
  expect(ticket).toMatchObject({ stage: 'done', field_values: { implementation: 'Complete' } });
});
// An observer that parses broken saved Ticket values throws during the startup audit, so the
// server never starts.
test('the startup audit records Tickets whose saved values no longer parse', () => {
  const db = fixture();
  const workflow = create(db).id;
  const holder = create(db).id;
  db.write((tx) => {
    tx.run("UPDATE tickets SET workflow_json='{' WHERE id=?", [workflow]);
    tx.run("UPDATE tickets SET ceiling_holder='{' WHERE id=?", [holder]);
  });
  const issues = db.write((tx) => record_ticket_integrity(tx, now));
  expect(issues.map((issue) => issue.detail.ticket_id).sort()).toEqual([workflow, holder].sort());
  expect(
    db.read((sql) =>
      sql.all('SELECT id FROM tickets WHERE integrity_error_reason IS NOT NULL ORDER BY id'),
    ),
  ).toEqual([workflow, holder].sort().map((id) => ({ id })));
});
