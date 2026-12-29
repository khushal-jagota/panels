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
  /** The CLI passes the note, because the workflow that Regular Staff shows does not have it. */
  shown?: { review_note?: string | null; review_note_by?: string | null },
): readonly string[] {
  const saved = workflow.stages.find((s) => s.id === stage);
  const { review_note, review_note_by } = shown?.review_note ? shown : (saved ?? {});
  const lines = (review_note ?? '').split(/\r?\n/).filter((line) => line.trim());
  return [
    ...(saved?.review_questions ?? []),
    ...lines.map((line) => `${line.trim()} (from ${review_note_by ?? 'the User'})`),
  ];
}

/** Each move of a review replaces its note, so a new Reviewer never gets an old one. */
export function with_review_note(
  workflow: TicketWorkflowDefinition,
  stage: string,
  note: string,
  /** Absent for the User. */
  by?: string,
): TicketWorkflowDefinition {
  return {
    ...workflow,
    stages: workflow.stages.map((s) => {
      if (s.id !== stage) return s;
      const { review_note: _note, review_note_by: _by, ...rest } = s;
      return note ? { ...rest, review_note: note, ...(by && { review_note_by: by }) } : rest;
    }),
  };
}

export function review_questions_text(questions: readonly string[]): string {
  return ['Review questions', ...questions.map((q, i) => `${i + 1}. ${q}`)].join('\n');
}
