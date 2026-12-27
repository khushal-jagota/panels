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

test('the documented workflow round trips, and stale values or a Brief out of place fail', () => {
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
  // A saved stage keeps its note, structure and design. New input cannot set the note.
  const structured = {
    ...parsed,
    stages: parsed.stages.map((s) =>
      s === stage
        ? {
            ...s,
            review_note: 'Is the total right?',
            structure: [
              { id: 'answer', kind: 'text', label: 'Answer', guidance: 'One line.' },
              { id: 'screens', kind: 'images', label: 'Screens', guidance: 'In order.' },
            ],
            design: { html: '<h1>{{answer}}</h1><part name="screens"></part>' },
          }
        : s,
    ),
  };
  expect(workflow_from_json(workflow_to_json(structured))).toEqual(structured);
  // Risk: a saved email part, which only code before a release had, makes its Ticket unreadable.
  const saved = JSON.parse(workflow_to_json(structured));
  const emailed = saved.stages.findIndex((s: { structure?: unknown }) => s.structure);
  saved.stages[emailed].structure = [
    { id: 'email', kind: 'draft', label: 'Email', guidance: 'One.' },
  ];
  expect(workflow_from_json(JSON.stringify(saved)).stages[emailed]).not.toHaveProperty('structure');
  expect(() => custom_workflow_from_dict({ ...shown, stages: structured.stages })).toThrow(
    'missing or unknown keys',
  );
  const authored = (change: object) => ({
    ...shown,
    stages: structured.stages.map(({ review_note: _, ...s }) =>
      s.id === stage.id ? { ...s, ...change } : s,
    ),
  });
  expect(custom_workflow_from_dict(authored({})).stages[1]).toMatchObject(authored({}).stages[1]!);
  // Risk: an author fixes one mistake at a time, or a card has a hole that only its reader sees.
  const refusals = (change: object) => {
    try {
      custom_workflow_from_dict(authored(change));
    } catch (error) {
      return (error as Error).message;
    }
    return '';
  };
  for (const id of ['__proto__', 'constructor', 'toString'])
    expect(
      refusals({ structure: [{ id, kind: 'text', label: 'Part', guidance: 'Write it.' }] }),
    ).toContain('reserved');
  const wrong_parts = refusals({
    structure: [
      { id: 'a b', kind: 'text', label: 'A', guidance: '' },
      { id: 'rent', kind: 'money', label: 'Rent', guidance: 'Per month.', limit: 2 },
    ],
  });
  for (const problem of ['needs an id of letters', 'needs a guidance', 'structure.rent'])
    expect(wrong_parts).toContain(problem);
  const wrong_design = refusals({
    design: {
      html: '<img src="https://a.example/a.png">{{#screens}}{{file}}{{idea}}<b data-value="{{number}}" onclick="go(\'{{caption}}\')">x</b><script>go("{{file}}")</script>',
    },
  });
  for (const problem of [
    'needs https://a.example/a.png',
    '{{idea}} is not a name',
    'not closed',
    'has {{caption}} in a script',
    'has {{file}} in a script',
  ])
    expect(wrong_design).toContain(problem);
  expect(refusals({ design: { layout: ['answer', { part: 'screen' }] } })).toContain(
    '"screen" is not a part. Use one of: answer, screens.',
  );
  expect(refusals({ design: { html: '@card.html' } })).toContain('beside your JSON file');

  const { stages, fields, label, guidance } = custom_workflow_from_dict(workflow);
  const check = (order: typeof stages, results: typeof fields) =>
    custom_workflow_from_dict({ label, guidance, stages: order, fields: results });
  const error = /Brief.*first/;
  expect(() => check(stages.slice(1), fields.slice(1))).toThrow(error);
  expect(() => check([stages[1], stages[0], ...stages.slice(2)], fields)).toThrow(error);
  expect(() => check(stages, [...fields].reverse())).toThrow(error);
});
