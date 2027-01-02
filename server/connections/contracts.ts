import type { RequestContext, RequestIdentity } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { ScriptCovers, ToolEffect } from '../shared/connections.ts';
import type { ConnectorOutcome, ConnectorTool } from './connector/client.ts';

/** A program that a person can allow once. A changed script has another SHA-256. */
export interface ConnectionScript {
  script_id: string;
  name: string;
  sha256: string;
}
/** A script of Regular Staff itself. Only code of the home names one, never a request. */
export interface BuiltInScript {
  built_in: string;
  /** What a person reads in the permissions of the account. */
  name: string;
}
export interface ScriptApproval {
  built_in: boolean;
  script_id: string;
  /** Null for a script of Regular Staff itself. */
  sha256: string | null;
  covers: ScriptCovers;
}
/** Who asks. A context comes from the signed-in request, never from a field that a caller fills in. */
export type Caller = RequestContext | BuiltInScript;
export interface ActionRequest {
  account: string;
  /** Null sends a request to the service outside its list of tools. */
  tool: string | null;
  input: Record<string, unknown>;
  script?: ConnectionScript | null;
  /** Refuses each tool that does not say that it reads, whatever the account allows. */
  only_reads?: boolean;
}
export interface FailedAction {
  state: 'failed';
  code: string;
  message: string;
  /** The refusal of the service. Null if the service did not answer. */
  status: number | null;
  headers: Record<string, string>;
}
export type ActionResult = { state: 'done'; result: unknown } | FailedAction;
export type ActionAnswer = ActionResult | { state: 'waiting'; card_id: string };
/** Hears when an agent changes something at one of these services, such as the calendar does. */
export interface AgentActionWatcher {
  watches(service: string): boolean;
  /** It runs the action itself, so that it can hold its own reading back until the end. */
  around(
    action: {
      readonly account_id: string;
      readonly input: Readonly<Record<string, unknown>>;
      /** An identity of a request also says for whom the agent works. */
      readonly agent: RequestContext & Partial<Pick<RequestIdentity, 'for_whom'>>;
    },
    act: () => Promise<ActionResult>,
  ): Promise<ActionResult>;
}
export type SignInAsked =
  { state: 'connected'; account_id: string } | { state: 'waiting'; card_id: string };
/** Only the card of a command takes `allow_command`. */
export type { CardAnswer } from '../shared/connection_answers.ts';
/** One tool that a request uses. The home names its effect, never the agent. */
export interface AskedTool {
  tool: string;
  description: string | null;
  effect: ToolEffect;
}

/** A sign-in where the person types a short code on a page of the service. */
export interface ShortCodeAttempt {
  readonly user_code: string;
  readonly sign_in_url: string;
  readonly expires_at: number;
  /** `approved` one time only. The login is gone after that. */
  poll(): Promise<
    | { readonly state: 'waiting' }
    /** `message` is for the person, when there is more to say than that it failed. */
    | { readonly state: 'failed' | 'timed_out' | 'not_approved'; readonly message?: string }
    /** `person` is needed only if the connector gets no copy, because nothing else knows the name. */
    | { readonly state: 'approved'; readonly login: string; readonly person?: string }
  >;
}
export type { ConnectorOutcome } from './connector/client.ts';
/** What a program did with a login. Only Connections decides if a refused login is dead. */
export type Acted<T> =
  | { readonly signed_in: true; readonly value: T }
  /** The service did not take the login. `pass_on` gives its answer to the caller after all. */
  | { readonly signed_in: false; pass_on(): T | Promise<T> };
/** What happens after a late "Allow once". A repeated `git push` is safe, a repeated `gh` is not. */
export type AfterAllow = 'home_does_it' | 'agent_repeats_it';
export interface ProgramAction {
  readonly account_id: string;
  /** All tools that this request uses. The strictest one counts. */
  readonly tools: readonly string[];
  /**
   * Nobody can say what this does. It asks like a request outside the list of tools, and an Off of
   * one of the tools still stops it.
   */
  readonly unclear?: boolean;
  /** The card shows all of it. */
  readonly input: Readonly<Record<string, unknown>>;
  readonly after_allow: AfterAllow;
  /** What the person reads if the login turns out to be dead. */
  readonly sign_in_reason: string;
}
export type ProgramAnswer<T> =
  | { readonly state: 'done'; readonly value: T }
  | { readonly state: 'blocked'; readonly reason: string; readonly signed_out?: true }
  | { readonly state: 'waiting'; readonly card_id: string }
  /** `message` is for the agent. The account shows "Signed out" already. */
  | { readonly state: 'signed_out'; readonly message: string };
/** A service whose own program, such as `git`, acts beside the connector with the same login. */
export interface ServiceProgram {
  /** Lines in the list of tools that only the program can use. One of them only reads. */
  readonly tools: readonly ConnectorTool[];
  /**
   * What the program must know beside the login to work on a machine whose home is away. The login
   * of a program goes into a copy only if the program has this.
   */
  facts_for_machine?(sql: ReadSql, machine_id: string): unknown;
  /** What to use in place of `staff service run` for these tools. */
  readonly use_instead: string;
  /** Does one request that a person allowed after the question. */
  send(login: string, input: Readonly<Record<string, unknown>>): Promise<Acted<ConnectorOutcome>>;
  /** False only when the service says that the login ended. */
  login_works(login: string): Promise<boolean>;
  readonly sign_in: {
    /** `entered` is what the person typed before the sign-in, such as an email address. */
    start(entered: Readonly<Record<string, string>> | null): Promise<ShortCodeAttempt>;
    /** Ends a login of the short code at the service. False: the service did not confirm it. */
    end(login: string): Promise<boolean>;
    /** `end` can also end the other logins of the person, so a new sign-in leaves the old one alone. */
    readonly end_can_end_others?: true;
  };
  readonly for_the_home_only?: ForTheHomeOnly;
}
/**
 * The login works for the home alone. The connector gets no copy, no agent sees the account, and
 * the account has no permissions that a person can choose.
 */
export interface ForTheHomeOnly {
  /** The list of services does not have it. */
  readonly service_name: string;
  /** The one that the person approves together with the sign-in. */
  readonly script: BuiltInScript;
  readonly renew_after_seconds: number;
  /** Gets the next login. This one must go on working, because calls can still use it. */
  renew(login: string): Promise<LoginRenewal>;
  /** The Tickets that still need this account. It cannot be disconnected before this is zero. */
  task_count(sql: ReadSql, account_id: string): number;
  /** Where the person sees what the account costs. */
  readonly billing_address: string;
}
export type LoginRenewal =
  | { readonly state: 'renewed'; readonly login: string }
  /** The person must sign in again. */
  | { readonly state: 'ended' }
  | { readonly state: 'no_answer' };

export const failed = (
  code: string,
  message: string,
  status: number | null = null,
  headers: Record<string, string> = {},
): FailedAction => ({ state: 'failed', code, message, status, headers });
export const SIGNED_OUT = 'signed_out';
export const NO_ANSWER = 'no_answer';
export const NO_ANSWER_MESSAGE =
  'No answer came back. It can have happened. Look at the service before you do it again.';
export const unclear_message = (said: string): string =>
  `No clear answer came back: ${said.replace(/\.$/, '')}. It can have happened. Look at the service before you do it again.`;
