/**
 * The rounds of a stage. A send back keeps the stage and puts a copy of it right after, for the
 * next proposal. `repeats` on each copy names the first round.
 */
import { BRIEF_FIELD_ID } from '../../../worker_types/contracts.ts';
import type {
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
export const is_sent_back = (ticket: Pick<Ticket, 'field_approvals'>, field: string) =>
  ticket.field_approvals[field]?.method === 'sent_back';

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
          field !== null && ticket.field_approvals[field] && !is_sent_back(ticket, field),
      )
      .map((s) => [
        first_round(ticket.workflow, s).gating_field!,
        ticket.field_values[s.gating_field!]!,
      ]),
  );
}

/** The workflow with a new round of this stage right after it. */
export function add_round(
  workflow: TicketWorkflowDefinition,
  stage_id: string,
): { workflow: TicketWorkflowDefinition; stage: string } {
  const at = workflow.stages.findIndex((s) => s.id === stage_id);
  const sent_back = workflow.stages[at]!;
  const first = first_round(workflow, sent_back);
  // A Manager can have added a stage with one of these names.
  const taken = new Set([
    ...workflow.stages.flatMap((s) => [s.id, s.gating_field, s.label]),
    ...workflow.fields.map((f) => f.id),
  ]);
  let number = rounds_of(workflow, sent_back).length + 1;
  const names = () => ({
    id: `${first.id}_${number}`,
    gating_field: `${first.gating_field}_${number}`,
    label: `${first.label} ${number}`,
  });
  while (Object.values(names()).some((name) => taken.has(name))) number += 1;
  const next: StageDefinition = { ...sent_back, ...names(), repeats: first.id };
  const field_at = workflow.fields.findIndex((f) => f.id === sent_back.gating_field) + 1;
  return {
    workflow: {
      ...workflow,
      stages: workflow.stages.toSpliced(at + 1, 0, next),
      fields: workflow.fields.toSpliced(field_at, 0, { id: next.gating_field!, label: next.label }),
    },
    stage: next.id,
  };
}
