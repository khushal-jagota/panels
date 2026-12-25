import type { OfferedModel } from '../../agent_sign_ins/contracts.ts';
import type { CommandSignInRecipe } from './sign_in.ts';

/**
 * The agent's own program signs in at the home, keeps the lasting sign-in in its own files and
 * renews it. OpenAI then sees the name of the agent, as its terms ask.
 */
export interface OwnProgramSignIn {
  readonly kind: 'own_program';
  readonly company: string;
  /** The oldest version whose sign-in this driver knows. */
  readonly minimum_version: string;
  /** The program ends with 0 by itself after the browser came back to it. */
  readonly sign_in: CommandSignInRecipe;
  /**
   * Renews the token when few minutes are left. No program says if OpenAI refused the renewal: it
   * fails, or gives the old token again.
   */
  token(program: HomeProgram): Promise<HomeProgramToken>;
  sign_out(program: HomeProgram): Promise<unknown>;
  /** A model of the ChatGPT plan, as this agent names it. */
  offered(model: OfferedModel): OfferedModel;
}
export interface HomeProgram {
  /** Runs the program to its end and gives its output, which can hold the lasting sign-in. */
  run(...args: string[]): Promise<string>;
  /** The text of a file in the settings folder of the program, which `manifest.home` names. */
  read(name: string): Promise<string>;
}
export interface HomeProgramToken {
  readonly secret: string;
  readonly ends_at_ms: number;
  readonly account_label: string | null;
}
/** The home asks the program again when this time is left. */
export const RENEW_BEFORE_END_MS = 4 * 60_000;
/** The page of "Sign in with ChatGPT", in the output of a program. */
export const CHATGPT_PAGE = /https:\/\/auth\.openai\.com\/api\/accounts\/authorize\?\S+/;
