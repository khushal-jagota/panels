/** One question about a text, for an agent with no tools, no files and no history. */
export interface SmallAgentQuestion {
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
export type AskSmallAgent = (
  question: SmallAgentQuestion,
  signal: AbortSignal,
) => Promise<{ answer: string }>;
/** The message is for the author of the question. */
export class SmallAgentFailed extends Error {}
