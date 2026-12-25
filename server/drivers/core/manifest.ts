/** Server-side static data about a driver. Readable without loading the driver's runtime. */
import type { AccountInstall, ProgramCheck } from './account_install.ts';
import type { OfferedModel } from '../../agent_sign_ins/contracts.ts';
import type { SignInRecipe, SignOutRecipe } from './sign_in.ts';
import type { ProbeRecipe } from './status.ts';

/** The sign-ins that the home can keep for the agents of other machines. */
export type HomeSignInKind = 'chatgpt';

/** One lasting key that a person makes one time, for all machines that borrow it. */
export interface HomeKey {
  /** Where the person makes the key, and ends it. */
  readonly page: string;
  readonly pays: 'plan' | 'plan_first' | 'use';
  /** Absent: the driver gives the key to its agent in another way. */
  readonly environment_name?: string;
  /** A request that costs nothing. An answer that is not named here says nothing about the key. */
  readonly test: {
    readonly address: string;
    /** Absent: `Authorization: Bearer`. */
    readonly key_header?: string;
    readonly headers?: Readonly<Record<string, string>>;
    /** Present: a POST. */
    readonly body?: (key: string) => unknown;
    /** Beside each 2xx. */
    readonly works?: readonly number[];
    /** `says`: this text must be in the answer. */
    readonly refused: readonly { readonly status: number; readonly says?: string }[];
    readonly end_header?: string;
  };
  /** Reads the answer of the test, or gives a fixed list. The best model is first. */
  models(answer: unknown): readonly OfferedModel[];
}

export interface DriverManifest {
  readonly executable: {
    readonly name: string;
    readonly override_environment_name?: string;
    /** An override naming this path under PLAN_APP_ROOT is ignored: a retired bundled copy. */
    readonly ignored_override_path?: string;
  };
  readonly home?: {
    readonly environment_name: string;
    readonly extra_environment_names?: readonly string[];
    readonly default_path: string;
    readonly isolated_directory_name: string;
    readonly skills_directory?: string;
    /** The provider behaves differently when the variable names the default path than when unset. */
    readonly leave_default_unset?: boolean;
  };
  readonly launcher_environment_names: readonly string[];
  /** Variables with these prefixes are the driver's own and never stored per environment. */
  readonly reserved_environment_prefixes?: readonly string[];
  /** The oldest CLI that has a native feature Panels consumes. No floor: no check. */
  readonly cli_floor?: {
    readonly minimum_version: string;
    readonly feature: string;
    readonly version_pattern: RegExp;
  };
  /** Tells the agent from another program that has its name. Absent: the name is enough. */
  readonly program_check?: ProgramCheck;
  /** How the shared engine installs this agent in the machine account. Absent: it cannot. */
  readonly account_install?: AccountInstall;
  /** What a release holds and checks for this driver. No release carries an agent. */
  readonly install?: {
    /** The release check installs this agent in an empty account and starts it. */
    readonly release_check?: boolean;
    /** Variables that check sets for this driver's tools. */
    readonly admission_environment?: Readonly<Record<string, string>>;
    readonly release_files?: readonly string[];
    /** On macOS, the installed PATH also holds the directory of this executable. */
    readonly darwin_path_executable?: boolean;
    /** Release-root paths that no package holds, because the app never loads them. */
    readonly pruned_paths?: readonly string[];
  };
  readonly status_recipe: ProbeRecipe;
  /** The kind that this agent takes on a machine without a sign-in of its own. Absent: none. */
  readonly home_sign_in?: HomeSignInKind | HomeKey;
  readonly sign_in?: SignInRecipe;
  readonly sign_out?: SignOutRecipe;
}
