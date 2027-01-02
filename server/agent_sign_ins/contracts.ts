import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { OfferedModel } from '../shared/cloud.ts';

/** What one agent needs to work on a machine that has no sign-in of its own. */
export interface AgentSignInMaterial {
  readonly secret: string;
  /** Counted from now, because the clock of a machine can be wrong. Null: it does not end. */
  readonly ends_in_ms: number | null;
  /** After this time the home has a newer one. */
  readonly renew_in_ms: number | null;
}
export interface HomeSignInView {
  /** `ended`: the service does not take it any more, so a person must sign in again. */
  readonly state: 'signed_in' | 'ended' | 'none';
  readonly account_label: string | null;
}
/** What a screen needs to ask for a sign-in. */
export interface HomeSignInFacts {
  /** `address`: the person signs in at a page. `key`: the person makes a key at `page`. */
  readonly kind: 'address' | 'key';
  readonly company: string;
  readonly page: string | null;
  /** Null: the company does not say it, so do not guess. */
  readonly pays: 'plan' | 'plan_first' | 'use' | null;
  /** In seconds. Null: it has no end, or the company does not tell it. */
  readonly ends_at: number | null;
  /** Present: why nobody can sign in now, in words for a person. */
  readonly problem?: string | null;
}
export interface ListedSignIn extends HomeSignInView, HomeSignInFacts {
  readonly backend_key: string;
  readonly account_id: string;
  readonly account_name: string | null;
  /** All agents that use this one sign-in or key, in the order of the list. */
  readonly agents: readonly string[];
  /** The tasks on machines that use this sign-in. While there is one, a sign-out is refused. */
  readonly task_count: number;
}
/** One way to sign in at a service. Each knows only its service, and no agent. */
export interface HomeSignIn {
  /** Inside a read or a write, give its `sql`. */
  view(sql?: ReadSql): HomeSignInView;
  /** When a person last signed in, or 0. A renewal does not change it. */
  signed_in_at_ms(sql?: ReadSql): number;
  facts(): HomeSignInFacts;
  sign_out(): Promise<void>;
  material(): Promise<AgentSignInMaterial>;
  models(): Promise<readonly OfferedModel[]>;
  /** Waits for a renewal that runs. */
  close(): void | Promise<void>;
}
/** A sign-in at a page of the company. */
export interface PageSignIn extends HomeSignIn {
  /** Gives the address that the person opens. */
  start(options: { another_account: boolean }): string | Promise<string>;
  /** Takes the address where the browser of the person ended. */
  finish(return_address: string): Promise<HomeSignInView>;
}

/** Where a machine asks for the material of one agent. */
export const AGENT_SIGN_IN_PATH = '/api/executor/agent-sign-ins';
/** The answer to a machine when a new question does not help. The machine then forgets the secret. */
export const SIGN_IN_NEEDED_CODE = 'agent_sign_in_needed';
/** The company does not take the key that a person gave. */
export const KEY_REFUSED_CODE = 'agent_key_refused';
/** A stop waits this long for a renewal. The whole stop has 30 seconds before it cuts connections. */
export const RENEWAL_STOP_MS = 10_000;
/** Each renewal uses up the last one, so only the home that runs the agents renews. */
export const not_renewed_here = (): PlannerError =>
  new PlannerError('retry_later', 'This home does not renew the sign-ins.');
