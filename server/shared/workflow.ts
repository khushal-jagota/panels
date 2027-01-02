import type { StageReviewerSetting } from './agentReviewer.ts';
import type { ProposalStructure, StageDesign } from '../tickets/logic/proposal_parts/contracts.ts';
/**
 * A worker stage runs on its own. A user stage is a discussion with a person that files after
 * agreement. A command stage is one shell command that Regular Staff runs on the Ticket's machine: its
 * output is the stage's proposal.
 */
export type StageOwnershipMode = 'worker' | 'user' | 'command';
/** What a command stage runs. It cannot change after the Ticket reaches the stage. */
export interface CommandStageDeclaration {
  /** Shell command text. Keep it short: the logic lives in a repository script. */
  readonly text: string;
  readonly time_limit_seconds: number;
  /** Names of the saved keys the command asks for at run time. Never a value. */
  readonly secret_names: readonly string[];
  /** An interrupted run starts again on its own. Off for a command that sends or deploys. */
  readonly safe_to_rerun: boolean;
}
/**
 * What a command stage does after a fail. Its stages come after the failed one, and then the
 * command runs again. `repair` is one ready stage. Without a value, the supervisor is told.
 */
export type AfterFail = 'repair' | readonly StageDefinition[];
/** The third fail stops the Ticket. */
export const MAX_REPAIRS = 2;
/** For a line that says what the stage does after a fail. */
export function after_fail_words(after_fail: AfterFail | undefined): string {
  if (after_fail === undefined) return 'Tell the Manager';
  const stages = after_fail === 'repair' ? ['Repair'] : after_fail.map((stage) => stage.label);
  return `${stages.join(', ')}, then run again`;
}
/** The Brief, or a new round of it. */
export const is_brief_field = (field: string) => /^brief(_\d+)?$/.test(field);
export interface ManifestStage {
  id: string;
  label: string;
  gating_field: string | null;
  is_terminal: boolean;
  ownership_mode: StageOwnershipMode | null;
  /** On a new round after a send back or a failed command: the ID of the first round. Only a Ticket's own stage has it. */
  repeats?: string;
  instructions?: string;
  /** What the memory learned for this stage. It comes before the instructions. */
  learned?: string;
  /** The version of its guidance. Absent for the first one. Only Regular Staff counts it. */
  version?: number;
  /** What a command stage does after a fail. */
  after_fail?: AfterFail;
}
export interface StageDefinition extends Readonly<ManifestStage> {
  readonly instructions: string;
  /** Present on a command stage, and only there. */
  readonly command?: CommandStageDeclaration;
  readonly review_questions?: readonly string[];
  /** The parts of the stage's proposal. A stage without it takes anything. */
  readonly structure?: readonly unknown[];
  /** How the card of those parts looks. The Worker does not get it. */
  readonly design?: Readonly<Record<string, unknown>>;
  /** Who reviews it on a new Ticket. Absent leaves it to the creator. A Ticket's own stage never has it. */
  readonly reviewer?: StageReviewerSetting;
  /** What the last Reviewer asked the present one to check. Only a saved Ticket workflow has it. */
  readonly review_note?: string;
  /** Who wrote the note. Absent for the User. */
  readonly review_note_by?: string;
}
export interface FieldDefinition {
  readonly id: string;
  readonly label: string;
}
export interface WorkerProfile {
  readonly specialist_skill: string;
  readonly default_model: string;
  readonly default_reasoning_effort: string | null;
  readonly toolset_profile: string;
  readonly default_backend: string;
  readonly default_account_id?: string;
}
export interface WorkflowDefinition {
  readonly stages: readonly StageDefinition[];
  readonly fields: readonly FieldDefinition[];
  readonly label: string;
  readonly guidance: string;
}
export interface WorkerTypeDefinition extends WorkflowDefinition {
  readonly worker_type: string;
  readonly worker_profile: WorkerProfile;
}
export interface TicketWorkflowDefinition extends WorkflowDefinition {
  readonly specialist_skill: string | null;
}
export interface WorkflowManifest<Stage extends ManifestStage = StageDefinition> {
  worker_type: string | null;
  label: string;
  guidance: string;
  stages: Stage[];
  fields: FieldDefinition[];
  advance: Record<string, string>;
  ceiling_range: string[];
  default_ceiling: string;
  worker_profile_id: string | null;
}
export type WorkflowControlsManifest = Omit<WorkflowManifest<ManifestStage>, 'guidance'>;
export interface WorkerTypeManifest extends WorkflowManifest {
  worker_type: string;
  worker_profile_id: string;
  creatable: boolean;
  default_backend: string;
  default_account_id?: string;
  default_model: string;
  default_reasoning_effort: string | null;
}

/** What a version of a stage holds. */
export interface StageGuidanceText {
  readonly learned: string;
  readonly instructions: string;
  readonly review_questions: readonly string[];
  /** The parts of the proposal and the look of its card. */
  readonly structure?: readonly unknown[];
  readonly design?: Readonly<Record<string, unknown>>;
  /** The older version that the User went back to. */
  readonly went_back_to?: number;
}
export interface SavedStageVersion extends StageGuidanceText {
  readonly version: number;
  readonly saved_at: number;
  /** `memory` for the memory, else the kind of the person or agent. Null for the first text. */
  readonly saved_by: string | null;
  readonly reason: string | null;
  /** The problem that this version must fix. */
  readonly problem: string | null;
}
export interface WaitingGuidance {
  readonly learned: string;
  readonly review_questions: readonly string[];
  readonly reason: string;
  readonly problem: string | null;
  /** The rules that stay: each line of today word for word, or its shorter rule. */
  readonly hard_facts?: string;
  /** The rules of the text of today that the new text says in fewer words, with their old lines. */
  readonly shorter?: readonly { readonly rule: string; readonly lines: readonly string[] }[];
  /** The lines of the text of today that the new text says in its own words, as the writer claims. */
  readonly in_paragraph?: readonly string[];
  /** The lines of the text of today that go away, word for word. */
  readonly left_out?: readonly string[];
}
export interface StageLearning {
  /** The memory does not change what is locked. */
  readonly guidance_locked: boolean;
  readonly locked_questions: readonly string[];
  /** The text of the memory that a lock keeps out, or that waits for the yes of the User. */
  readonly waiting: WaitingGuidance | null;
  readonly versions: readonly SavedStageVersion[];
}
export const LEAVES_OUT = 'It leaves out what you wrote yourself';
export const BRINGS_BACK = 'It brings back what you removed';
type VersionOrigin = Pick<SavedStageVersion, 'version' | 'saved_by' | 'went_back_to'>;
/** Else a text of the memory goes into use by itself, when no lock keeps it out. */
export const needs_a_yes = (reason: string, versions: readonly VersionOrigin[]): boolean =>
  reason.includes(LEAVES_OUT) || reason.includes(BRINGS_BACK) || back_at_version(versions) !== null;
/** The version that the User went back to, until they use a text of the memory again. */
export function back_at_version(versions: readonly VersionOrigin[]): number | null {
  const last = versions
    .filter(({ went_back_to, saved_by }) => went_back_to !== undefined || saved_by === 'memory')
    .reduce<VersionOrigin | null>(
      (newest, one) => (newest && newest.version > one.version ? newest : one),
      null,
    );
  return last?.went_back_to ?? null;
}
export interface WorkerTypeLearning {
  /** Which model and effort fit, in the words of the User. It changes no setting. */
  readonly advice: string;
  readonly stages: Readonly<Record<string, StageLearning>>;
}

// The stored Worker type record, exactly as GET /api/worker-types/{type} returns it
// and POST /api/worker-types takes it back. The write door replaces the whole record
// and refuses unknown keys, so an edit reads this, changes one value, and posts it
// back unchanged otherwise.
export type WorkerTypeRecordStage = ManifestStage & {
  review_questions?: string[];
  /** Who reviews it on a new Ticket. Absent leaves it to the creator. */
  reviewer?: StageReviewerSetting;
  /** The parts of its proposal, and how the card looks. Absent when it takes anything. */
  structure?: ProposalStructure;
  design?: StageDesign;
  /** A command stage's command. Agents declare it at creation; the editor keeps it as it is. */
  command?: CommandStageDeclaration;
};

export type WorkerTypeRecord = {
  guidance?: string;
  worker_type: string;
  label: string;
  stages: WorkerTypeRecordStage[];
  fields: FieldDefinition[];
  profile: WorkerProfile;
};
