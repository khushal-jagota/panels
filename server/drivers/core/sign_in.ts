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
  cancel(session_id: string): Promise<SignInSession>;
  /**
   * Throws SignInReturnUrlRefused for an address it cannot take, and the session stays in force.
   * The pasted text carries a one-time code. The engine must never log, store or return it.
   */
  submit_return_url?(session_id: string, return_url: string): Promise<SignInSession>;
  sign_out?(): Promise<void>;
  /**
   * For an account that leaves for good. `unconfirmed`: nobody is signed in here any more, but
   * nothing says that the provider ended the login. It throws if the login is still here.
   */
  sign_out_for_removal?(): Promise<'confirmed' | 'unconfirmed'>;
}
export class SignInUnavailable extends Error {}
export class UnknownSignInSession extends Error {}
export class SignInReturnUrlRefused extends Error {}

export type SignInRecipe = CommandSignInRecipe | AcpDelegatedSignInRecipe;
export interface SignInAnswer {
  readonly prompt: RegExp;
  readonly send: string;
}
export interface CommandSignInRecipe {
  readonly kind: 'command';
  readonly arguments: readonly string[];
  /** The login of older versions, tried when the agent ends before it offers a link. */
  readonly older_arguments?: readonly string[];
  /** Run in a hidden terminal, for an agent that refuses a plain pipe. */
  readonly terminal?: boolean;
  readonly environment?: Readonly<Record<string, string>>;
  readonly answers?: readonly SignInAnswer[];
  readonly link: RegExp;
  readonly code?: RegExp;
  readonly paste?: SignInPaste;
  /**
   * The agent keeps running after a sign-in, such as a terminal app that goes on to its main
   * screen. The engine watches one ACP peer for a transition from signed out to signed in.
   */
  readonly keeps_running?: boolean;
  /** A dedicated login command with no separate identity reader reports success by exit code. */
  readonly confirms_on_exit?: boolean;
  /** Without identity status, require a fresh usable model of the provider just signed in. */
  readonly confirm_model_prefix?: string;
}
export type SignInPaste =
  | { readonly kind: 'code'; readonly browser_can_finish?: boolean }
  /**
   * The address the browser ended on. It must be `return_address` and carry the link's own
   * `state_parameter`, and the link must name `return_address` as its `redirect_uri`.
   */
  | { readonly kind: 'address'; readonly return_address: string; readonly state_parameter: string };
export interface AcpDelegatedSignInRecipe {
  readonly kind: 'acp_delegated';
  readonly arguments: readonly string[];
  readonly method_id: string;
}
export type SignOutRecipe =
  | {
      readonly kind: 'command';
      readonly arguments: readonly string[];
      readonly terminal?: boolean;
      readonly answers?: readonly SignInAnswer[];
      /** What the agent prints if the provider did not confirm the sign-out. It can end with code 0. */
      readonly unconfirmed?: RegExp;
      /** It keeps the logins of other providers. Models in the next list then prove such a login. */
      readonly keeps_other_providers?: true;
    }
  /** For an agent that signs out one login by its ID. It is over when `saved_logins` finds none. */
  | {
      readonly kind: 'each_saved_login';
      readonly list_arguments: readonly string[];
      /** `{login}` is the ID. */
      readonly arguments: readonly string[];
      /** The whole sign-out of older versions, which refuse `list_arguments`. */
      readonly older_arguments: readonly string[];
    }
  | { readonly kind: 'acp'; readonly arguments: readonly string[] }
  | { readonly kind: 'remove_files'; readonly paths: readonly string[] };
