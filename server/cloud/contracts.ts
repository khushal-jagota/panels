/** What the rest of Regular Staff sees of a cloud computer: a machine made for one Ticket or Manager. */
import type { KeptWorkView } from '../machines/contracts.ts';

export type CloudProblemKind =
  | 'payment'
  | 'plan_full'
  /** The sign-in of the account that pays for the computers ended. */
  | 'login_ended'
  /** The seller says that the computer does not exist. A person starts a new one. */
  | 'lost'
  /** Three tries to set up the computer failed. */
  | 'setup_failed'
  | 'other';
export interface CloudProblem {
  readonly kind: CloudProblemKind;
  /** Words of the seller or of the setup. The screens have their own words for each kind. */
  readonly detail: string;
  readonly since_ms: number;
}
export interface CloudView {
  readonly machine_id: string;
  /**
   * `waits_for_a_free_computer`: the plan of the account is full, and it starts by itself.
   * `stopped`: a person must act, and `problem` says why.
   */
  readonly state:
    'starting' | 'working' | 'waking' | 'asleep' | 'waits_for_a_free_computer' | 'stopped';
  readonly since_ms: number;
  readonly problem: CloudProblem | null;
  /** The computer stays while only it has this work. The list can be shorter than `count`. */
  readonly kept_work: { readonly kept: readonly KeptWorkView[]; readonly count: number } | null;
}
export interface OfferedModel {
  readonly model_id: string;
  readonly display_name: string;
  readonly reasoning_effort_options: readonly string[];
  readonly default_reasoning_effort: string | null;
}
/** An agent that can work on a computer that does not exist yet. */
export interface OfferedAgent {
  readonly backend_key: string;
  readonly models: readonly OfferedModel[];
}
