/**
 * The rounds of a stage. A send back keeps the stage and puts a copy of it right after, for the
 * next proposal. `repeats` on each copy names the first round.
 */
import { BRIEF_FIELD_ID } from '../../../worker_types/contracts.ts';
import type {
  AfterFail,
  StageDefinition,
  TicketWorkflowDefinition,
  WorkflowDefinition,
} from '../../../worker_types/contracts.ts';
import type { Ticket } from '../../contracts.ts';

const first_id = (stage: StageDefinition) => stage.repeats ?? stage.id;

export function rounds_of(definition: WorkflowDefinition, stage: StageDefinition) {
  return definition.stages.filter((s) => first_id(s) === first_id(stage));
}
export function first_round(definition: WorkflowDefinition, stage: StageDefinition) {
  return rounds_of(definition, stage)[0]!;
}
/** An agent can still name a stage that has a newer round by the ID in its guide. */
export function newest_round_id(definition: WorkflowDefinition, stage_id: string): string {
  const stage = definition.stages.find((s) => s.id === stage_id);
  return stage ? rounds_of(definition, stage).at(-1)!.id : stage_id;
}
/** The stage whose accepted result the current stage follows. An earlier round is not one. */
export function stage_before(definition: WorkflowDefinition, stage_id: string) {
  const stage = definition.stages.find((s) => s.id === stage_id);
  if (!stage) return undefined;
  return definition.stages[definition.stages.indexOf(first_round(definition, stage)) - 1];
}
/** The round before this one. Other stages can stand between them after a fail. */
export function last_round(definition: WorkflowDefinition, stage: StageDefinition) {
  const rounds = rounds_of(definition, stage);
  return rounds[rounds.findIndex((s) => s.id === stage.id) - 1];
}
export const is_sent_back = (ticket: Pick<Ticket, 'field_approvals'>, field: string) =>
  ticket.field_approvals[field]?.method === 'sent_back';

export const is_failed = (ticket: Pick<Ticket, 'field_approvals'>, field: string) =>
  ticket.field_approvals[field]?.method === 'failed';
/** Its text stays as it was, and it is not a result that later work can use. */
export const is_ended_round = (ticket: Pick<Ticket, 'field_approvals'>, field: string) =>
  is_sent_back(ticket, field) || is_failed(ticket, field);

/** The Brief to work from: the newest round that has a text. */
export function brief_field(ticket: Pick<Ticket, 'workflow' | 'field_values'>): string | null {
  const brief = ticket.workflow.stages.find((s) => s.gating_field === BRIEF_FIELD_ID);
  if (!brief) return null;
  const written = rounds_of(ticket.workflow, brief).filter(
    (s) => ticket.field_values[s.gating_field!] !== undefined,
  );
  return (written.at(-1) ?? brief).gating_field;
}
/** The accepted results by the field of the first round, so a command reads the same names. */
export function accepted_fields(ticket: Ticket): Record<string, string> {
  const { stages } = ticket.workflow;
  return Object.fromEntries(
    stages
      .filter(
        ({ gating_field: field }) =>
          field !== null && ticket.field_approvals[field] && !is_ended_round(ticket, field),
      )
      .map((s) => [
        first_round(ticket.workflow, s).gating_field!,
        ticket.field_values[s.gating_field!]!,
      ]),
  );
}

/** The names of a stage with the first number that no other stage or field has. */
function free_names(
  workflow: TicketWorkflowDefinition,
  { id, gating_field, label }: StageDefinition,
  number: number,
) {
  // A Manager can have added a stage with one of these names.
  const taken = new Set([
    ...workflow.stages.flatMap((s) => [s.id, s.gating_field, s.label]),
    ...workflow.fields.map((f) => f.id),
  ]);
  const names = () =>
    number === 1
      ? { id, gating_field: gating_field!, label }
      : {
          id: `${id}_${number}`,
          gating_field: `${gating_field}_${number}`,
          label: `${label} ${number}`,
        };
  while (Object.values(names()).some((name) => taken.has(name))) number += 1;
  return names();
}
function put_after(
  workflow: TicketWorkflowDefinition,
  stage: StageDefinition,
  next: StageDefinition,
): TicketWorkflowDefinition {
  const field_at = workflow.fields.findIndex((f) => f.id === stage.gating_field) + 1;
  return {
    ...workflow,
    stages: workflow.stages.toSpliced(workflow.stages.indexOf(stage) + 1, 0, next),
    fields: workflow.fields.toSpliced(field_at, 0, { id: next.gating_field!, label: next.label }),
  };
}

/** The workflow with a new round of this stage right after it. */
export function add_round(
  workflow: TicketWorkflowDefinition,
  stage_id: string,
): { workflow: TicketWorkflowDefinition; stage: string } {
  const ended = workflow.stages.find((s) => s.id === stage_id)!;
  const first = first_round(workflow, ended);
  const next: StageDefinition = {
    ...ended,
    ...free_names(workflow, first, rounds_of(workflow, ended).length + 1),
    repeats: first.id,
  };
  return { workflow: put_after(workflow, ended, next), stage: next.id };
}

const REPAIR: StageDefinition = {
  id: 'needs_repair',
  label: 'Repair',
  gating_field: 'repair',
  is_terminal: false,
  ownership_mode: 'worker',
  instructions:
    'Find why the command failed and repair the cause. Do not weaken the check to make it pass. ' +
    'Commit the repair as you did the work before it. Then propose: what was wrong, and what you changed. ' +
    'If you cannot repair it, tell your supervisor and do not propose.',
};
/** The workflow with a new round of a failed command, and the stages that come before it. */
export function add_stages_after_fail(
  before: TicketWorkflowDefinition,
  stage_id: string,
  after_fail: AfterFail,
): { workflow: TicketWorkflowDefinition; added: StageDefinition[]; round: string } {
  const round = add_round(before, stage_id);
  let { workflow } = round;
  let last = workflow.stages.find((s) => s.id === stage_id)!;
  const added = (after_fail === 'repair' ? [REPAIR] : after_fail).map((given) => {
    const stage: StageDefinition = { ...given, ...free_names(workflow, given, 1) };
    // The Ticket keeps its Reviewers in its review plan.
    const { reviewer: _reviewer, ...saved } = stage;
    workflow = put_after(workflow, last, saved);
    last = saved;
    return stage;
  });
  return { workflow, added, round: round.stage };
}
