/** An explicit move starts a new conversation from the same canonical work record. */
export type WorkMoveOwner =
  { kind: 'ticket'; id: string } | { kind: 'manager'; id: string } | { kind: 'chief' };
export interface WorkMoveRequest {
  owner: WorkMoveOwner;
  machine_id: string;
}
export interface WorkMoveProof {
  published_branch: string | null;
  published_revision: string | null;
}
export interface WorkMoveSource extends WorkMoveProof {
  /** The files that the home refused. They stay on the source machine. */
  files_refused?: readonly string[];
  /** All of them, when `files_refused` holds only the first ones. */
  files_refused_count?: number;
  /** The files that the home holds and cannot send to another machine. */
  files_unsent?: readonly string[];
  /** The source had no checkout, and the new one is not what the source last had. */
  checkout_note?: string;
  /** The source gave no commit. The new checkout starts from what the home knows. */
  home_start?: { branch: string; revision: string | null };
}
export interface WorkMoveResult {
  owner: WorkMoveOwner;
  title: string;
  machine_id: string;
  moved: boolean;
  error: string | null;
  /** What a person must know about a move that worked. */
  note?: string;
}
export interface WorkMoveBatchResult {
  results: WorkMoveResult[];
}

export interface WorkMoveStatus {
  move_everything_machine_id: string | null;
}

/** Browser operations retain progress independently of the request and screen. */
export type WorkMovePhase =
  | 'queued'
  | 'stopping'
  | 'verifying'
  | 'recording'
  | 'recovering'
  | 'starting'
  | 'complete'
  | 'failed';
export interface WorkMovePhaseTime {
  phase: WorkMovePhase;
  started_at_ms: number;
  finished_at_ms: number | null;
}
export interface WorkMoveItem {
  conversation_id: string | null;
  owner: WorkMoveOwner;
  title: string;
  phase: WorkMovePhase;
  phases: WorkMovePhaseTime[];
  result: WorkMoveResult | null;
  note?: string;
}
export interface WorkMoveOperation {
  operation_id: string;
  machine_id: string;
  everything: boolean;
  started_at_ms: number;
  finished_at_ms: number | null;
  items: WorkMoveItem[];
}
export interface WorkMoveOperationsResponse {
  operations: WorkMoveOperation[];
}
