import { instruction_files } from '../../agent_homes/agent_home.ts';
import { CHIEF_LABEL, NO_FURTHER_REVIEW } from '../../shared/identity.ts';
import type { RunChoice } from '../../conversation/logic/run_choice.ts';
import { ConversationRoleMaterials, FLOOR_DEFAULT_ACCESS } from '../../conversation/contracts.ts';
import type { ConversationAccess, WorkspacePathPolicy } from '../../conversation/contracts.ts';
import { RECAP_MAX_CHARS } from '../../tickets/logic/recap.ts';
const DISPLAY_TERMS =
  ` In messages, recaps and proposals, use the roles User, ${CHIEF_LABEL}, Manager and Worker. ` +
  `Skills and commands call the User the owner, and ${CHIEF_LABEL} the Chief. ` +
  'Use User instead of Owner or You. Call a Ticket a Worker, such as 12 Workers running. Commands, skills and stored data say Ticket for the same thing. Say Worker owned or Paired for stages. ' +
  `Use Reviewer, Needs User review, Needs Manager review, Review at [stage], ${NO_FURTHER_REVIEW}, Approve and Send back. ` +
  'Distinguish User permission for tools from review of a proposal. Keep commands, identifiers and quotations exact.';
/** Null: the home of the agent names its instructions. */
const role_directive = (role_skill: string | null): string =>
  role_skill === null
    ? `First read the files that ${instruction_files()} in your start folder mark "At the start". They explain the system and your job.`
    : `Read the \`panels\` skill first, then \`${role_skill}\`. They explain the system and your job.`;
const SUBAGENTS =
  ' `staff subagent start` gives a part of your work to a sub-agent of any program and model. Give each one its own files.';
const worker_role_text = (instructions: string): string =>
  `You are the Ticket Worker. ${instructions} ` +
  'Inspect relevant docs, source and tests together. Reuse findings across stages. ' +
  'Every call resends context. Batch independent work, limit command output and wait for checks. Inspect results before reporting. ' +
  'For slow commands request a long initial wait. Avoid polling. If a check fails, separate the task from unrelated failures before investigating them. ' +
  'Preserve every check and gate. Keep proposals concise with specific evidence. ' +
  `When filing, run staff ticket propose --stage <stage> and staff recap (max ${RECAP_MAX_CHARS} characters) together. Do not repeat proposals in chat.` +
  SUBAGENTS +
  DISPLAY_TERMS;
export const WORKER_ROLE_TEXT = worker_role_text(
  'The full skills, workflow and Brief supplied here count as their kickoff reads. ' +
    'Follow all instructions. The saved guide wins conflicts. Read any missing skills and Ticket fields in full.',
);
export const WORKER_WITH_FILES_ROLE_TEXT = worker_role_text(
  `Your instructions stand in your home folder. ${instruction_files()} there say which file to read when. ` +
    'Follow all instructions. The file of the stage wins conflicts. Read any missing Ticket fields in full.',
);
function repositories_text(shared_workspace_folder: string): string {
  return shared_workspace_folder ? ` The repositories are under ${shared_workspace_folder}.` : '';
}
function home_folder_text(shared_workspace_folder: string): string {
  return (
    " Your start folder is your own. Use it to keep things for yourself: notes, scratch files, and rules you want to remember. Don't copy what is already recorded in Tickets or elsewhere in Regular Staff." +
    repositories_text(shared_workspace_folder)
  );
}
export function chief_role_text(
  shared_workspace_folder: string,
  instructions_in_files = false,
): string {
  return (
    `${role_directive(instructions_in_files ? null : 'panels-chief-of-staff')} You are The Boss.${SUBAGENTS}${DISPLAY_TERMS}` +
    home_folder_text(shared_workspace_folder)
  );
}
export function manager_role_text(
  shared_workspace_folder: string,
  instructions_in_files = false,
): string {
  return `${role_directive(instructions_in_files ? null : 'panels-manager')} You are a Manager.${SUBAGENTS}${DISPLAY_TERMS}${repositories_text(shared_workspace_folder)}`;
}
export const REVIEWER_ROLE_TEXT =
  'You review one proposal of a Ticket. You are not its Worker, and you did not do this work. ' +
  'Judge the proposal by the instructions of its stage, the Brief and the review questions. Look at the real result, not only at the text. ' +
  'Send back only what must change, and say why. ' +
  'Decide in this turn, with one command: approve, send back, or move the review. ' +
  'Nobody reads what you write here, and nobody answers a question. ' +
  'Move the review if you cannot judge it, or if the same problem comes back after a send back. ' +
  'Do not do the work of the Worker. Do not commit, push, or change files or records.' +
  DISPLAY_TERMS;
export interface ConversationStartValues extends RunChoice {
  role_materials: ConversationRoleMaterials;
  workspace_folder: string;
  access: ConversationAccess;
  workspace_path_policy: WorkspacePathPolicy;
  machine_id: string;
}
export function worker_conversation_role_materials(
  ticket_id: string,
  instructions_in_files = false,
): ConversationRoleMaterials {
  return new ConversationRoleMaterials({
    role_text: instructions_in_files ? WORKER_WITH_FILES_ROLE_TEXT : WORKER_ROLE_TEXT,
    identity_environment_variables: [
      ['PLAN_ACTOR', 'worker'],
      ['PLAN_TICKET_ID', ticket_id],
    ],
  });
}
export function chief_conversation_role_materials(
  shared_workspace_folder: string,
  instructions_in_files = false,
): ConversationRoleMaterials {
  return new ConversationRoleMaterials({
    role_text: chief_role_text(shared_workspace_folder, instructions_in_files),
    identity_environment_variables: [['PLAN_ACTOR', 'chief']],
  });
}
export function manager_role_materials(
  manager_id: string,
  shared_workspace_folder: string,
  instructions_in_files = false,
): ConversationRoleMaterials {
  return new ConversationRoleMaterials({
    role_text: manager_role_text(shared_workspace_folder, instructions_in_files),
    identity_environment_variables: [
      ['PLAN_ACTOR', 'manager'],
      ['PLAN_MANAGER_ID', manager_id],
    ],
  });
}
export function resolve_manager_conversation_start(o: {
  manager_id: string;
  choice: RunChoice;
  workspace_folder: string;
  shared_workspace_folder: string;
  machine_id: string;
  instructions_in_files?: boolean;
}): ConversationStartValues {
  return {
    ...o.choice,
    role_materials: manager_role_materials(
      o.manager_id,
      o.shared_workspace_folder,
      o.instructions_in_files,
    ),
    workspace_folder: o.workspace_folder,
    access: FLOOR_DEFAULT_ACCESS,
    workspace_path_policy: 'home_relative',
    machine_id: o.machine_id,
  };
}
export function resolve_worker_conversation_start(o: {
  ticket_id: string;
  choice: RunChoice;
  workspace_folder: string;
  workspace_path_policy?: WorkspacePathPolicy;
  machine_id: string;
  instructions_in_files?: boolean;
}): ConversationStartValues {
  return {
    ...o.choice,
    role_materials: worker_conversation_role_materials(o.ticket_id, o.instructions_in_files),
    workspace_folder: o.workspace_folder,
    workspace_path_policy: o.workspace_path_policy ?? 'home_relative',
    access: FLOOR_DEFAULT_ACCESS,
    machine_id: o.machine_id,
  };
}
/** An agent that reviews starts in the Ticket's folder, with the model that its Reviewer choice names. */
export function resolve_reviewer_conversation_start(o: {
  ticket_id: string;
  project_id: string | null;
  choice: RunChoice;
  workspace_folder: string;
  workspace_path_policy: WorkspacePathPolicy;
  machine_id: string;
}): ConversationStartValues {
  return {
    ...o.choice,
    role_materials: new ConversationRoleMaterials({
      role_text: REVIEWER_ROLE_TEXT,
      identity_environment_variables: [
        ['PLAN_ACTOR', 'reviewer'],
        ['PLAN_TICKET_ID', o.ticket_id],
        ['PLAN_TICKET_WORKSPACE_MANAGED', '1'],
        ['PLAN_TICKET_PROJECT_ID', o.project_id ?? ''],
      ],
    }),
    workspace_folder: o.workspace_folder,
    workspace_path_policy: o.workspace_path_policy,
    access: FLOOR_DEFAULT_ACCESS,
    machine_id: o.machine_id,
  };
}
export function resolve_agent_conversation_start(o: {
  choice: RunChoice;
  workspace_folder: string;
  shared_workspace_folder: string;
  machine_id: string;
  instructions_in_files?: boolean;
}): ConversationStartValues {
  return {
    ...o.choice,
    role_materials: chief_conversation_role_materials(
      o.shared_workspace_folder,
      o.instructions_in_files,
    ),
    workspace_folder: o.workspace_folder,
    access: FLOOR_DEFAULT_ACCESS,
    workspace_path_policy: 'home_relative',
    machine_id: o.machine_id,
  };
}
