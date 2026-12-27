import { supervisor_with_id } from '../../../managers/supervisors.ts';
import { OWNER, PlannerError, type Principal } from '../../../core/contracts.ts';
import type { StageReviewerSetting } from '../../../shared/agentReviewer.ts';
import type { WorkflowDefinition } from '../../../worker_types/contracts.ts';
import type { StageReviewers, Ticket } from '../../contracts.ts';
import { approvalEndsTicket } from '../status_presentation.ts';
import { newest_round_id } from './rounds.ts';
import { advance_target, stage_definition, stage_index } from './stages.ts';

/** The Reviewer that a stage of a workflow names, on a Ticket of this supervisor. */
export function stage_reviewer(setting: StageReviewerSetting, manager_id: string) {
  if (setting === 'none') return null;
  if (setting === 'owner') return OWNER;
  return setting === 'supervisor'
    ? supervisor_with_id(manager_id)
    : ({ kind: 'agent', id: setting } as Principal);
}
export function eligible_holder(p: Principal, manager_id: string): boolean {
  const supervisor = supervisor_with_id(manager_id);
  return (
    p.kind === 'owner' ||
    p.kind === 'agent' ||
    (p.kind === supervisor.kind && p.id === supervisor.id)
  );
}

function completion_follows(stage: string, definition: WorkflowDefinition): boolean {
  return approvalEndsTicket(definition.stages, stage);
}

export function resolve_ceiling(d: WorkflowDefinition, raw: string): string {
  const stage = d.stages.find((s) => s.id === raw) ?? d.stages.find((s) => s.gating_field === raw);
  if (stage) return newest_round_id(d, stage.id);
  throw new PlannerError('scope_invalid', 'unknown ceiling', { ceiling: raw });
}

function parse_next_ceiling(
  raw: string | null,
  workflow: WorkflowDefinition,
  current_stage: string,
): string | null {
  if (completion_follows(current_stage, workflow)) {
    const target = advance_target(workflow, current_stage)!;
    if (raw === null || raw === 'none' || raw === 'done' || raw === target) return target;
    throw new PlannerError('scope_invalid', 'final approval authorizes completion through Done');
  }
  if (raw === null || raw === 'none') return raw;
  try {
    return resolve_ceiling(workflow, raw);
  } catch (error) {
    if (!(error instanceof PlannerError)) throw error;
    throw new PlannerError('scope_invalid', 'unknown next_ceiling', { next_ceiling: raw });
  }
}

/**
 * The ceiling and holder that approving the proposal at `stage` sets. `next_ceiling` is what the
 * approver asked for: a stage, its field, `none` for the next stage, or null. An approver who names
 * no Reviewer keeps the one that the plan names for that ceiling, else the present one.
 */
export function approval_onward(o: {
  stage: string;
  holder: Principal;
  stage_reviewers: StageReviewers;
  manager_id: string;
  next_ceiling: string | null;
  next_holder: Principal | null;
  workflow: WorkflowDefinition;
}): { ceiling: string; ceiling_holder: Principal } {
  const d = o.workflow;
  const target = advance_target(d, o.stage);
  if (target === null) throw new PlannerError('validation', 'stage has no advance target');
  const requested = parse_next_ceiling(o.next_ceiling, d, o.stage);
  let ceiling: string;
  if (stage_definition(d, target).is_terminal) ceiling = target;
  else if (requested === null)
    throw new PlannerError('scope_missing', 'accept requires the onward ceiling', {
      missing: ['next_ceiling'],
    });
  else if (requested === 'none') ceiling = target;
  else if (!d.stages.some((s) => s.id === requested))
    throw new PlannerError('scope_invalid', 'unknown next_ceiling', { next_ceiling: requested });
  else if (stage_index(d, requested) < stage_index(d, target))
    throw new PlannerError('scope_invalid', 'next_ceiling must be at or beyond the new stage', {
      next_ceiling: requested,
      new_stage: target,
    });
  else ceiling = requested;
  const ceiling_holder = o.next_holder ?? o.stage_reviewers[ceiling] ?? o.holder;
  if (
    ceiling !== 'done' &&
    o.next_holder === null &&
    !eligible_holder(ceiling_holder, o.manager_id)
  )
    throw new PlannerError(
      'validation',
      `Choose the User or the direct supervisor with --holder owner or --holder ${o.manager_id}.`,
    );
  return { ceiling, ceiling_holder };
}

/** A pending proposal cannot be waved past by a ceiling edit. */
export function edited_ceiling(o: {
  ticket_id: string;
  stage: string;
  ceiling: string;
  has_pending_proposal: boolean;
  requested: string;
  workflow: WorkflowDefinition;
}): string {
  const d = o.workflow;
  const ceiling = resolve_ceiling(d, o.requested);
  if (
    o.has_pending_proposal &&
    stage_index(d, ceiling) > Math.max(stage_index(d, o.stage), stage_index(d, o.ceiling))
  )
    throw new PlannerError(
      'validation',
      'a proposal is pending; use explicit accept to raise the ceiling past its stage',
      { ticket_id: o.ticket_id },
    );
  return ceiling;
}

export function default_ceiling(d: WorkflowDefinition): string {
  return d.stages[0]!.id;
}

export function validate_ticket_position(
  d: WorkflowDefinition,
  stage: string,
  ceiling: string,
  allow_historical_terminal_ceiling = false,
): void {
  const s = stage_definition(d, stage);
  if (s.is_terminal && (allow_historical_terminal_ceiling || ceiling === stage)) return;
  if (!d.stages.some((s) => s.id === ceiling))
    throw new PlannerError('scope_invalid', "ceiling outside the type's range", {
      workflow: d.label,
      ceiling,
    });
}
