/** One question about a text, for an agent with no tools, no files and no history. */
export interface SmallAgentQuestion {
  account_id: string;
  model: string;
  reasoning: string;
  text: string;
  question: string;
  /** The answer is one of these. Without them it is a short text. */
  answers?: readonly string[];
}
export interface SmallAgentCall {
  model: string;
  reasoning: string;
  instructions: string;
  message: string;
}
/** Register at dispatch so that a timeout counts even when no price comes back. */
export type SmallAgentMeter = (model: string, account: string) => (cost_usd: number) => void;
export type AskSmallAgent = (
  question: SmallAgentQuestion,
  signal: AbortSignal,
  meter?: SmallAgentMeter,
) => Promise<{ answer: string }>;
/** The message is for the author of the question. */
export class SmallAgentFailed extends Error {}
