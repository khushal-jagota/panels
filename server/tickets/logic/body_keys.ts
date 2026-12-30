export const TICKET_CREATE_KEYS = [
  'worker_type',
  'workflow',
  'stage_review_questions',
  'employee_backend',
  'employee_launch_model',
  'employee_launch_reasoning_effort',
  'employee_account_id',
  'machine_id',
  'title',
  'brief',
  'deadline',
  'starting_branch',
  'repositories',
  'project',
  'project_id',
  'manager',
  'blocked_by_ticket_ids',
  'stage_reviewers',
  'ceiling',
  'ceiling_holder',
] as const;
export const TICKET_EDIT_KEYS = [
  'title',
  'deadline',
  'starting_branch',
  'project',
  'project_id',
  'manager',
  'recap',
  'field_values',
  'replaced_field_values',
  'filed_texts',
  'replaced_filed_texts',
  'add_stages',
  'remove_stages',
  'expected_stage_reviewers',
  'stage_reviewers',
  'ceiling',
  'ceiling_holder',
  'review_note',
  'without_memory',
] as const;
/** The keys that a person or agent writes. The command changes the name of an account to its ID. */
export const WRITTEN_CREATE_KEYS = TICKET_CREATE_KEYS.map((key) =>
  key === 'employee_account_id' ? 'employee_account' : key,
);
export type TicketCreateKey = (typeof TICKET_CREATE_KEYS)[number];
export type TicketEditKey = (typeof TICKET_EDIT_KEYS)[number];
