import { CLI_COMMAND } from './command_name.ts';
import {
  TICKET_EDIT_KEYS,
  type TicketCreateKey,
  type TicketEditKey,
} from '../tickets/logic/body_keys.ts';
import { WRITTEN_CREATE_KEYS } from '../tickets/logic/body_keys.ts';
import { MAX_COMMAND_TIME_LIMIT_SECONDS } from '../worker_types/contracts.ts';

/** The command takes the name of an account, and sends its ID. */
const CREATE: Record<Exclude<TicketCreateKey, 'employee_account_id'> | 'employee_account', string> =
  {
    worker_type: `Worker type id from ${CLI_COMMAND} worker-type list. Required unless workflow is given.`,
    stage_review_questions:
      'Map stage IDs to lists of extra review questions for this Ticket. Each stage must exist and accept proposals. Questions follow those of the Worker type. The Ticket keeps its skill and launch defaults.',
    workflow: `For presets and custom workflows, needs_brief must come first and gate the first field, brief. Supply label, guidance, stages and fields for custom workflows. Copied derived values must match. A stage owner is worker, user or command. A command stage adds command: {text, time_limit_seconds (1 to ${MAX_COMMAND_TIME_LIMIT_SECONDS}), secret_names, safe_to_rerun}; Regular Staff runs the text in the worktree, and its output is the proposal. A command stage can also set after_fail, what happens when the command fails: "repair" (the Worker repairs, then the command runs again) or your own list of stages that come before it runs again, such as [{"label","instructions"}]. Such a stage takes the keys of a stage except structure, design and after_fail, and reviewer (none, owner, supervisor or BACKEND/MODEL/REASONING. Default: none). After two repairs, or without after_fail, the supervisor is told. A stage can also set structure, the parts of its proposal, and design, how its card looks. A design can name an HTML file beside this JSON file: {"html": "@card.html"}.`,
    employee_backend: 'Backend that runs the Worker. Default: the Worker type setting.',
    employee_launch_model:
      'Model on that backend, for example the one that you run on. A workflow without a Worker type needs a backend and a model.',
    employee_launch_reasoning_effort: 'Reasoning effort, for a model that takes one, or null.',
    employee_account: `Account of that backend, by its name from ${CLI_COMMAND} account list. Name one when the program has several and you specify a backend or model.`,
    machine_id: `Destination from ${CLI_COMMAND} machine list. Default: the home.`,
    title: 'Required. A short title.',
    brief:
      'Optional Markdown text for the required Brief. If omitted or blank, the Worker drafts it. The same review stage applies to both authors.',
    deadline: 'A date (YYYY-MM-DD) or ISO week (YYYY-Www), or null.',
    starting_branch:
      'Remote branch for the initial checkout and default pull request target, or null.',
    repositories: `Further repositories of the project that this Ticket needs too, by name (${CLI_COMMAND} project show). A repository with ticket_use every_ticket comes without this. The Worker can also add one later.`,
    project:
      'Project name. Default: the project of the Manager. If the Manager has none, name one, or the Worker gets no code.',
    project_id: 'Project id. Use project or project_id.',
    manager:
      'Who supervises it: {"kind":"manager","id":"MANAGER_ID"} or {"kind":"chief","id":"chief"}. Default: The Boss.',
    blocked_by_ticket_ids: 'Ticket ids this Ticket waits for.',
    stage_reviewers:
      'Instead of ceiling and ceiling_holder, give every nonterminal stage id a principal (User, direct supervisor or agent) or null for None. An agent is {"kind":"agent","id":"BACKEND/MODEL/REASONING"}. For a named account, write BACKEND@ACCOUNT. MODEL and REASONING can be empty. Include at least one review. Workers must use the Brief review path.',
    ceiling: 'The first Stage that needs review. Default: Brief.',
    ceiling_holder:
      'Use {"kind":"owner","id":"owner"} or the direct supervisor from manager, or an agent as in stage_reviewers. The creator is the default only if eligible. Otherwise set ceiling_holder explicitly. It replaces the Reviewers of the Worker type. From a Worker, it replaces only the Reviewer of the Brief.',
  };
const EDIT: Record<TicketEditKey, string> = {
  title: 'A new title.',
  deadline: 'A date (YYYY-MM-DD) or ISO week (YYYY-Www), or null to clear it.',
  starting_branch: 'Remote branch for new checkouts and default pull request target, or null.',
  project: 'Project name, or null.',
  project_id: 'Project id, or null.',
  manager: 'Move it: {"kind":"manager","id":"MANAGER_ID"} or {"kind":"chief","id":"chief"}.',
  recap: 'Replace the recap text.',
  field_values:
    'Stage result fields to replace: {"FIELD_ID": "text"}. Editing clears the approval.',
  replaced_field_values:
    'Required with field_values: the text each field held when you read it, {"FIELD_ID": "text"}. The edit is refused if a field changed since.',
  filed_texts:
    'New text for finished stages whose results have parts, {"FIELD_ID": "text"}. Read the text as editable_text from GET /api/tickets/TICKET/workspace/fields/FIELD_ID. HTML parts are not in it, and stay as they are.',
  replaced_filed_texts:
    'Required with filed_texts: the editable_text each field held when you read it, {"FIELD_ID": "text"}.',
  add_stages: `Stages to add ahead of the current one, on this Ticket only: [{"before","label","instructions"}]. before is the id of the stage that follows, or done. instructions tell the Worker what to do and what its result holds. Optional: reviewer (a principal, or null for None. Default: the supervisor of the Ticket) and any key that a stage of a workflow takes at creation (${CLI_COMMAND} ticket schema create), such as ownership_mode, command (if your program asks first, the User must allow it once), after_fail, review_questions, and structure and design (${CLI_COMMAND} structure schema). To change or move a stage ahead, remove it and add it with the same id in one edit. It keeps its Reviewer and every key that you do not give. null drops a key.`,
  remove_stages:
    'Ids of stages to remove, ahead of the current one. If a removed stage has a review, it moves to the next stage, or to a new stage in its place.',
  stage_reviewers:
    'Map unfinished stage ids to Reviewer principals or null. An agent is {"kind":"agent","id":"BACKEND/MODEL/REASONING"}. For a named account, write BACKEND@ACCOUNT. Only the named stages change. A pending review cannot be removed.',
  expected_stage_reviewers: 'Optional plan from ticket show. An edit fails if reviews changed.',
  ceiling: 'A new review stage.',
  ceiling_holder:
    'Reviewer: User, The Boss, a Manager or an agent, as {"kind","id"}. The id of an agent is BACKEND/MODEL/REASONING.',
  review_note:
    'Only the User, The Boss and an agent that reviews. Goes with a move of one review. Each line is one more review question.',
  without_memory:
    'true lets the Worker work without the memory. The memory still learns from the Ticket.',
};
const PRESET_EXAMPLE = {
  worker_type: `ID from ${CLI_COMMAND} worker-type list`,
  title: 'Export the report',
  brief: 'Export all 12 rows of the sample report to CSV. Keep the column names.',
  manager: { kind: 'chief', id: 'chief' },
  ceiling_holder: { kind: 'chief', id: 'chief' },
  stage_review_questions: {
    needs_brief: ['Does it name every column of the report?'],
  },
};
const EXAMPLES: Record<'create' | 'edit', Record<string, unknown>> = {
  create: {
    employee_backend: 'BACKEND KEY',
    employee_launch_model: 'MODEL ID',
    title: 'Add the export button',
    brief: 'Add an export button to the report page.',
    manager: { kind: 'chief', id: 'chief' },
    workflow: {
      label: 'Export',
      guidance: 'Keep the export simple.',
      stages: [
        {
          id: 'needs_brief',
          label: 'Brief',
          gating_field: 'brief',
          is_terminal: false,
          ownership_mode: 'worker',
          instructions: 'Describe the job.',
        },
        {
          id: 'needs_work',
          label: 'Work',
          gating_field: 'work',
          is_terminal: false,
          ownership_mode: 'worker',
          instructions: 'Do the work.',
        },
        {
          id: 'needs_checks',
          label: 'Checks',
          gating_field: 'checks',
          is_terminal: false,
          ownership_mode: 'command',
          instructions: 'Regular Staff runs the tests. Their output is the proposal.',
          command: {
            text: 'npm test',
            time_limit_seconds: 1800,
            secret_names: [],
            safe_to_rerun: true,
          },
          after_fail: 'repair',
        },
        {
          id: 'done',
          label: 'Done',
          gating_field: null,
          is_terminal: true,
          ownership_mode: null,
          instructions: '',
        },
      ],
      fields: [
        { id: 'brief', label: 'Brief' },
        { id: 'work', label: 'Work' },
        { id: 'checks', label: 'Checks' },
      ],
    },
  },
  edit: {
    title: 'Add the CSV export button',
    deadline: '2026-12-01',
    add_stages: [
      {
        before: 'needs_consequences',
        label: 'Security check',
        instructions:
          'Read the diff for leaked secrets and open routes. The result lists each finding, or says that there are none.',
      },
    ],
    remove_stages: ['needs_what_changes'],
  },
};
export function ticket_schema_document(operations: string[]) {
  return Object.fromEntries(
    operations.map((operation) => {
      const keys = operation === 'create' ? WRITTEN_CREATE_KEYS : TICKET_EDIT_KEYS;
      const meaning: Record<string, string> = operation === 'create' ? CREATE : EDIT;
      return [
        operation,
        {
          command: `${CLI_COMMAND} ticket ${operation}${operation === 'edit' ? ' TICKET_ID' : ''} < FILE`,
          keys: Object.fromEntries(keys.map((key) => [key, meaning[key]])),
          ...(operation === 'create' ? { preset_example: PRESET_EXAMPLE } : {}),
          example: EXAMPLES[operation as 'create' | 'edit'],
        },
      ];
    }),
  );
}
export function ticket_schema_text(document: ReturnType<typeof ticket_schema_document>): string {
  const sections = Object.entries(document).map(([operation, entry]) => {
    const width = Math.max(...Object.keys(entry.keys).map((key) => key.length)) + 2;
    return [
      `ticket ${operation} takes one JSON object: ${entry.command}`,
      ...Object.entries(entry.keys).map(([key, meaning]) => `  ${key.padEnd(width)}${meaning}`),
      ...(entry.preset_example
        ? ['Worker type with extra review questions:', '  ' + JSON.stringify(entry.preset_example)]
        : []),
      'Example:',
      `  ${JSON.stringify(entry.example)}`,
    ].join('\n');
  });
  return sections.join('\n\n');
}
