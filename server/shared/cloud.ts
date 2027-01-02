/** What the home says about cloud computers. The screens hold the words for a person. */
import type { KeptWorkView } from '../machines/contracts.ts';

export type CloudState =
  /** No account for cloud computers is connected yet. */
  | 'waits_for_setup'
  | 'starting'
  | 'working'
  | 'waking'
  | 'asleep'
  /** The plan of the account is full. It starts by itself when a computer is free. */
  | 'waits_for_computer'
  /** A person must act, and `problem` says why. */
  | 'stopped';
export type CloudProblem =
  /** `account` is the seller of the computers, and any other value is an agent account ID. */
  | { readonly kind: 'sign_in'; readonly account: string }
  | { readonly kind: 'payment' }
  | { readonly kind: 'plan_full' }
  /** The seller says that the computer does not exist. */
  | { readonly kind: 'lost' }
  | { readonly kind: 'setup_failed'; readonly reason: string }
  /** The computer stays while only it has this work. `kept` can be shorter than `count`. */
  | {
      readonly kind: 'work_not_pushed';
      readonly kept: readonly KeptWorkView[];
      readonly count: number;
    };
export interface CloudView {
  readonly state: CloudState;
  readonly since_ms: number;
  readonly problem: CloudProblem | null;
}
/** One row of the page with all cloud computers. */
export interface CloudComputerRow extends CloudView {
  readonly machine_id: string;
  readonly owner: {
    readonly kind: 'ticket' | 'manager';
    readonly id: string;
    readonly title: string;
  } | null;
}
export interface OfferedModel {
  readonly model_id: string;
  readonly display_name: string;
  readonly reasoning_effort_options: readonly string[];
  readonly default_reasoning_effort: string | null;
}
/** An agent that can work on a cloud computer with its sign-in at the home. The best model is first. */
export interface OfferedAgent {
  readonly account_id?: string;
  readonly backend_key: string;
  readonly models: readonly OfferedModel[];
}
/** What is lost with a computer. `kept` can be shorter than `count`. */
export interface KeptCloudWork {
  readonly kept: readonly KeptWorkView[];
  readonly count: number;
}
