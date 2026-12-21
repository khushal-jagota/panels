import { OWNER, PlannerError, type Principal } from '../../../core/contracts.ts';
import type { WorkflowDefinition } from '../../../worker_types/contracts.ts';
import type { StageReviewers, Ticket, TicketEdit } from '../../contracts.ts';
import { edited_ceiling, eligible_holder } from './review.ts';
import { stage_index } from './stages.ts';

function remaining(d: WorkflowDefinition, stage: string) {
  return d.stages.slice(stage_index(d, stage)).filter((s) => !s.is_terminal);
}

/** Only this summary is materialized for old clients and indexed reads. */
export function review_plan(d: WorkflowDefinition, stage: string, reviewers: StageReviewers) {
  const stages = remaining(d, stage);
  if (
    Object.keys(reviewers).length !== stages.length ||
    stages.some((s) => !Object.hasOwn(reviewers, s.id))
  )
    throw new PlannerError('validation', 'Specify one Reviewer or null for each unfinished stage.');
  const next = stages.find((s) => reviewers[s.id] !== null);
  return {
    stage_reviewers: Object.fromEntries(stages.map((s) => [s.id, reviewers[s.id]])),
    ceiling: next?.id ?? 'done',
    ceiling_holder: next ? reviewers[next.id]! : OWNER,
  };
}

export function initial_reviews(d: WorkflowDefinition, ceiling: string, holder: Principal) {
  const at = stage_index(d, ceiling);
  return Object.fromEntries(
    d.stages.filter((s) => !s.is_terminal).map((s, i) => [s.id, i < at ? null : holder]),
  );
}

/** A shortcut changes only the interval through its target, inclusive. */
export function shortcut(
  d: WorkflowDefinition,
  stage: string,
  plan: StageReviewers,
  target: string,
  reviewer: Principal,
) {
  if (stage_index(d, target) < stage_index(d, stage))
    throw new PlannerError('scope_invalid', 'The review stage has already passed.');
  const result = { ...plan };
  for (const s of remaining(d, stage)) {
    if (s.id === target) {
      result[s.id] = reviewer;
      break;
    }
    result[s.id] = null;
  }
  return result;
}

export function check_expected_reviews(plan: StageReviewers, expected?: StageReviewers) {
  if (!expected) return;
  if (
    Object.keys(plan).length !== Object.keys(expected).length ||
    Object.entries(plan).some(([key, p]) => {
      const prior = expected[key];
      return p === null ? prior !== null : prior?.kind !== p.kind || prior.id !== p.id;
    })
  )
    throw new PlannerError(
      'validation',
      'The review plan changed. Check the latest choices and try again.',
    );
}

export function edit_reviews(t: Ticket, edit: TicketEdit, kind: string, manager: string | null) {
  check_expected_reviews(t.stage_reviewers, edit.expected_stage_reviewers);
  const moved = manager !== t.manager_id || kind !== t.manager_kind;
  let plan = { ...t.stage_reviewers };
  if (moved)
    for (const [stage, p] of Object.entries(plan)) {
      if (p && !eligible_holder(p, kind, manager)) plan[stage] = edit.ceiling_holder ?? OWNER;
    }
  if (edit.stage_reviewers) {
    if (edit.ceiling !== undefined || edit.ceiling_holder)
      throw new PlannerError('validation', 'Use either stage_reviewers or the ceiling shortcut.');
    plan = { ...plan, ...edit.stage_reviewers };
  } else if (edit.ceiling !== undefined || edit.ceiling_holder) {
    const target =
      edit.ceiling === undefined
        ? t.ceiling
        : edited_ceiling({
            ticket_id: t.id,
            stage: t.stage,
            ceiling: t.ceiling,
            has_pending_proposal: !!t.pending_proposal,
            requested: edit.ceiling,
            workflow: t.workflow,
          });
    if (target === 'done' && edit.ceiling === undefined)
      throw new PlannerError('validation', 'Choose a stage for the Reviewer.');
    plan = shortcut(
      t.workflow,
      t.stage,
      plan,
      target,
      edit.ceiling_holder ?? plan[t.ceiling] ?? OWNER,
    );
  }
  if (t.pending_proposal && !plan[t.stage])
    throw new PlannerError(
      'validation',
      'A pending proposal needs a Reviewer. Use Approve to accept it.',
    );
  return review_plan(t.workflow, t.stage, plan);
}
