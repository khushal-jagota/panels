import type { RequestContext } from '../core/contracts.ts';
import type { ToolEffect } from '../shared/connections.ts';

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
/** Who asks. A context comes from the signed-in request, never from a field that a caller fills in. */
export type Caller = RequestContext | BuiltInScript;
export interface ActionRequest {
  account: string;
  /** Null sends a request to the service outside its list of tools. */
  tool: string | null;
  input: Record<string, unknown>;
  script?: ConnectionScript | null;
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
export type SignInAsked =
  { state: 'connected'; account_id: string } | { state: 'waiting'; card_id: string };
export type CardAnswer = 'once' | 'always' | 'everything' | 'decline';
/** One tool that a request uses. The home names its effect, never the agent. */
export interface AskedTool {
  tool: string;
  description: string | null;
  effect: ToolEffect;
}

export const failed = (
  code: string,
  message: string,
  status: number | null = null,
  headers: Record<string, string> = {},
): FailedAction => ({ state: 'failed', code, message, status, headers });
export const NO_ANSWER = 'no_answer';
export const NO_ANSWER_MESSAGE =
  'No answer came back. It can have happened. Look at the service before you do it again.';
