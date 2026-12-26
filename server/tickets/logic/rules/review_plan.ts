import { OWNER, PlannerError, type Principal } from '../../../core/contracts.ts';
import type { StageDefinition, WorkflowDefinition } from '../../../worker_types/contracts.ts';
import type { StageReviewers, Ticket, TicketEdit } from '../../contracts.ts';
import { is_draft } from '../proposal_parts/contracts.ts';
import { edited_ceiling, eligible_holder } from './review.ts';
import { newest_round_id } from './rounds.ts';
import { stage_index } from './stages.ts';

/** An approval of a draft sends it, so nobody but the User reviews that stage. */
const only_user = (stage: StageDefinition, reviewer: Principal | null) =>
  is_draft(stage) ? OWNER : reviewer;
/** Somebody named these Reviewers, so a wrong one is an error and not changed in silence. */
export function check_named_reviewers(d: WorkflowDefinition, named: StageReviewers): void {
  for (const stage of d.stages)
    if (Object.hasOwn(named, stage.id) && is_draft(stage) && named[stage.id]?.kind !== 'owner')
      throw new PlannerError(
        'validation',
        `Only the User can review ${stage.label}, because the review sends the message.`,
      );
}

function remaining(d: WorkflowDefinition, stage: string) {
  return d.stages.slice(stage_index(d, stage)).filter((s) => !s.is_terminal);
}

export function review_plan(d: WorkflowDefinition, stage: string, reviewers: StageReviewers) {
  const stages = remaining(d, stage);
  if (
    Object.keys(reviewers).length !== stages.length ||
    stages.some((s) => !Object.hasOwn(reviewers, s.id))
  )
    throw new PlannerError('validation', 'Specify one Reviewer or null for each unfinished stage.');
  const plan = Object.fromEntries(stages.map((s) => [s.id, only_user(s, reviewers[s.id]!)]));
  const next = stages.find((s) => plan[s.id] !== null);
  return {
    stage_reviewers: plan,
    ceiling: next?.id ?? 'done',
    ceiling_holder: next ? plan[next.id]! : OWNER,
  };
}

export function initial_reviews(d: WorkflowDefinition, ceiling: string, holder: Principal) {
  const at = stage_index(d, ceiling);
  return Object.fromEntries(
    d.stages.filter((s) => !s.is_terminal).map((s, i) => [s.id, i < at ? null : holder]),
  );
}

export function shortcut(
  d: WorkflowDefinition,
  stage: string,
  plan: StageReviewers,
  target: string,
  reviewer: Principal,
) {
  if (stage_index(d, target) < stage_index(d, stage))
    throw new PlannerError('scope_invalid', 'The review stage has already passed.');
  check_named_reviewers(d, { [target]: reviewer });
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

export function edit_reviews(t: Ticket, edit: TicketEdit, manager: string) {
  check_expected_reviews(t.stage_reviewers, edit.expected_stage_reviewers);
  const moved = manager !== t.manager_id;
  let plan = { ...t.stage_reviewers };
  if (moved)
    for (const [stage, p] of Object.entries(plan)) {
      if (p && !eligible_holder(p, manager)) plan[stage] = edit.ceiling_holder ?? OWNER;
    }
  if (edit.stage_reviewers) {
    if (edit.ceiling !== undefined || edit.ceiling_holder)
      throw new PlannerError('validation', 'Use either stage_reviewers or the ceiling shortcut.');
    check_named_reviewers(t.workflow, edit.stage_reviewers);
    for (const [stage, p] of Object.entries(edit.stage_reviewers))
      plan[newest_round_id(t.workflow, stage)] = p;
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
