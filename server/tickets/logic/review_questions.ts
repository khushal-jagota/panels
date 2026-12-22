import { PlannerError } from '../../core/contracts.ts';
import { is_record } from '../../core/records.ts';
import type { TicketWorkflowDefinition, WorkflowDefinition } from '../../worker_types/contracts.ts';

export function review_questions(value: unknown): string[] {
  if (!Array.isArray(value))
    throw new PlannerError('validation', 'Review questions must be a list.');
  return value.map((question) => {
    if (typeof question !== 'string' || !question.trim() || /[\r\n]/.test(question))
      throw new PlannerError('validation', 'Each review question must be one nonempty line.');
    return question.trim();
  });
}

export function parse_stage_review_questions(value: unknown): Record<string, string[]> {
  if (!is_record(value))
    throw new PlannerError(
      'validation',
      'stage_review_questions must map stage IDs to lists of review questions.',
    );
  return Object.fromEntries(
    Object.entries(value).map(([id, questions]) => [id, review_questions(questions)]),
  );
}

export function require_review_stage(terminal: boolean): void {
  if (terminal)
    throw new PlannerError(
      'validation',
      'The Done stage cannot accept review questions. Choose a stage with a proposal.',
    );
}

/** Extend the resolved workflow. Never edit a stage shared with the preset. */
export function add_review_questions(
  workflow: TicketWorkflowDefinition,
  additions: Record<string, string[]>,
): TicketWorkflowDefinition {
  const stages = [...workflow.stages];
  for (const [id, questions] of Object.entries(additions)) {
    const index = stages.findIndex((stage) => stage.id === id);
    if (index < 0)
      throw new PlannerError(
        'validation',
        `Unknown stage "${id}" in stage_review_questions. Use a stage ID from the workflow.`,
      );
    const stage = stages[index];
    require_review_stage(stage.is_terminal);
    if (questions.length)
      stages[index] = {
        ...stage,
        review_questions: [...(stage.review_questions ?? []), ...questions],
      };
  }
  return { ...workflow, stages };
}

export function questions_for_review(
  workflow: WorkflowDefinition,
  stage: string,
): readonly string[] {
  return workflow.stages.find((s) => s.id === stage)?.review_questions ?? [];
}

export function review_questions_text(questions: readonly string[], indent = ''): string {
  return ['Review questions', ...questions.map((q, i) => `${i + 1}. ${q}`)]
    .map((line) => indent + line)
    .join('\n');
}
