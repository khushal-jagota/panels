import { expect, test } from 'vitest';
import {
  add_review_questions,
  parse_stage_review_questions,
  with_review_note,
} from '../tickets/logic/review_questions.ts';
import { custom_workflow_from_dict, workflow_from_json, workflow_to_json } from './store.ts';
import { workflow_manifest } from './registry.ts';
import { ticket_schema_document } from '../cli/ticket_schema.ts';

const workflow = ticket_schema_document(['create']).create!.example.workflow;

test('the documented workflow round trips and stale derived values fail', () => {
  const parsed = custom_workflow_from_dict(workflow);
  const stage = parsed.stages[1];
  const first = 'Does the export include all rows?';
  const extra = 'Are column names intact?';
  const custom = custom_workflow_from_dict({
    ...workflow_manifest(parsed),
    stages: parsed.stages.map((s) => (s === stage ? { ...s, review_questions: [first] } : s)),
  });
  const extended = add_review_questions(custom, { [stage.id]: [extra] });
  expect(custom.stages[1].review_questions).toEqual([first]);
  expect(custom_workflow_from_dict(workflow_manifest(extended)).stages[1].review_questions).toEqual(
    [first, extra],
  );
  expect(() => add_review_questions(custom, { done: [extra] })).toThrow('Done stage');
  expect(() => add_review_questions(custom, { wrong: [extra] })).toThrow('Unknown stage "wrong"');
  expect(() => parse_stage_review_questions({ [stage.id]: [' '] })).toThrow('one nonempty line');
  const shown = workflow_manifest(parsed);
  expect(custom_workflow_from_dict(shown)).toEqual(parsed);
  // An agent can copy a Ticket's shown workflow. The User's note was for that Ticket only.
  const noted = with_review_note({ ...parsed, specialist_skill: null }, stage.id, first);
  expect(custom_workflow_from_dict(workflow_manifest(noted))).toEqual(parsed);
  const adapted = workflow_manifest(parsed, 'coding', null);
  expect(custom_workflow_from_dict(adapted, 'coding', 'panels-worker-coding')).toEqual(parsed);
  expect(() => custom_workflow_from_dict({ ...shown, default_ceiling: 'done' })).toThrow(
    'default_ceiling does not match',
  );
  expect(() => custom_workflow_from_dict({ ...shown, surprise: true })).toThrow(
    'missing or unknown keys',
  );
  // A saved stage keeps its note, structure and design. New input cannot set them.
  const structured = {
    ...parsed,
    stages: parsed.stages.map((s) =>
      s === stage
        ? {
            ...s,
            review_note: 'Is the total right?',
            structure: [{ id: 'answer', kind: 'text' }],
            design: { html: 'a1' },
          }
        : s,
    ),
  };
  expect(workflow_from_json(workflow_to_json(structured))).toEqual(structured);
  expect(() => custom_workflow_from_dict({ ...shown, stages: structured.stages })).toThrow(
    'missing or unknown keys',
  );
});

// A valid stage order alone cannot detect an omitted or misplaced Brief field.
test('new custom workflows require the Brief stage and its field first', () => {
  const { stages, fields, label, guidance } = custom_workflow_from_dict(workflow);
  const check = (order: typeof stages, results: typeof fields) =>
    custom_workflow_from_dict({ label, guidance, stages: order, fields: results });
  const error = /Brief.*first/;
  expect(() => check(stages.slice(1), fields.slice(1))).toThrow(error);
  expect(() => check([stages[1], stages[0], ...stages.slice(2)], fields)).toThrow(error);
  expect(() => check(stages, [...fields].reverse())).toThrow(error);
});
