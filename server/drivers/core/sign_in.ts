/** Signing a backend in from Panels. */
export type SignInState = 'pending' | 'awaiting_return_url' | 'confirmed' | 'unconfirmed' | 'ended';
export interface SignInSession {
  readonly session_id: string;
  readonly state: SignInState;
  readonly verification_url: string | null;
  readonly user_code: string | null;
  /** ISO datetime strings preserve source microseconds. */
  readonly started_at: Date | string;
  readonly deadline_at: Date | string;
  readonly detail: string | null;
  readonly account_label: string | null;
  /** While 'awaiting_return_url': what the person pastes back. Older sessions mean an address. */
  readonly paste: SignInPaste['kind'] | null;
}
export interface DriverSignInController {
  read(): SignInSession | null;
  start(): Promise<SignInSession>;
  /** Throws UnknownSignInSession when the session is not the one in force. */
  cancel(session_id: string): Promise<SignInSession>;
  /**
   * For a session in 'awaiting_return_url'. Throws UnknownSignInSession like cancel, and
   * SignInReturnUrlRefused for an address it cannot take; the session stays in force.
   */
  submit_return_url?(session_id: string, return_url: string): Promise<SignInSession>;
  sign_out?(): Promise<void>;
}
/** The backend cannot start a sign-in, or sign out, now. */
export class SignInUnavailable extends Error {}
export class UnknownSignInSession extends Error {}
/** The pasted return address is not one this sign-in can take. Its message says why. */
export class SignInReturnUrlRefused extends Error {}

/**
 * How a driver signs its agent in, read by the one shared engine (`sign_in_engine.ts`). Plain
 * data: the agent's own login command, or the ACP sign-in that hands the link over.
 */
export type SignInRecipe = CommandSignInRecipe | AcpDelegatedSignInRecipe;
/** Text the agent prints, and the line Regular Staff sends when it shows. `$1` in `send` is
 * replaced by the prompt's first group, such as a menu number read off the menu. */
export interface SignInAnswer {
  readonly prompt: RegExp;
  readonly send: string;
}
export interface CommandSignInRecipe {
  readonly kind: 'command';
  /** After the executable. `{home}` stands for the driver's resolved home. */
  readonly arguments: readonly string[];
  /** The login of older versions, tried when the agent ends before it offers a link. */
  readonly older_arguments?: readonly string[];
  /** Run in a hidden terminal, for an agent that refuses a plain pipe. */
  readonly terminal?: boolean;
  /** Set for the login only, over the machine's provider environment. */
  readonly environment?: Readonly<Record<string, string>>;
  /** Each is sent once, in order, when its prompt shows after the previous answer. */
  readonly answers?: readonly SignInAnswer[];
  /** The address the person opens, matched in the agent's output. */
  readonly link: RegExp;
  /** Group 1 is the one-time code to show. Absent: the link carries everything. */
  readonly code?: RegExp;
  /** What the person pastes back. Absent: the agent finishes by itself after approval. */
  readonly paste?: SignInPaste;
  /**
   * The agent keeps running after a sign-in, such as a terminal app that goes on to its main
   * screen. The engine then asks the status probe while it waits, and stops the agent once the
   * probe no longer reads it signed out.
   */
  readonly keeps_running?: boolean;
}
export type SignInPaste =
  /** A one-time code from the vendor's page. */
  | { readonly kind: 'code' }
  /**
   * The address the browser ended on. It must be `return_address` and carry the link's own
   * `state_parameter`, and the link must name `return_address` as its `redirect_uri`.
   */
  | { readonly kind: 'address'; readonly return_address: string; readonly state_parameter: string };
/** ACP `authenticate` with a method that returns the link and code to the client. */
export interface AcpDelegatedSignInRecipe {
  readonly kind: 'acp_delegated';
  /** After the executable: the agent's ACP command. */
  readonly arguments: readonly string[];
  /** The auth method id, also the `_meta` client flag that offers it. */
  readonly method_id: string;
}
/** How a driver signs its agent out. */
export type SignOutRecipe =
  /** The agent's own logout command. */
  | {
      readonly kind: 'command';
      readonly arguments: readonly string[];
      readonly terminal?: boolean;
      readonly answers?: readonly SignInAnswer[];
    }
  /** ACP `logout`, through the agent's ACP command. */
  | { readonly kind: 'acp'; readonly arguments: readonly string[] }
  /** Remove the agent's login files, relative to its resolved home. */
  | { readonly kind: 'remove_files'; readonly paths: readonly string[] };
