/** Server-side static data about a driver. Readable without loading the driver's runtime. */
import type { DriverAccess } from '../../agent_access/contracts.ts';
import type { AccountInstall, ProgramCheck } from './account_install.ts';
import type { HomeKey } from './home_key.ts';
import type { OwnProgramSignIn } from './own_program.ts';
import type { SignInRecipe, SignOutRecipe } from './sign_in.ts';
import type { ProbeRecipe } from './status.ts';

/** What the home can keep for the agents of other machines. */
export type HomeSignInKind = 'chatgpt' | HomeKey | OwnProgramSignIn;
export type SkillForm = 'links' | 'copies';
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
    /**
     * Where this agent reads skills, inside its home, and if it follows links there. Check both with
     * the real program: an agent that skips our skills can stay silent.
     */
    readonly skills: { readonly directory: string; readonly form: SkillForm };
    /** Folders in it that only our driver makes. They stay after a home is removed, and it names them. */
    readonly driver_folders?: readonly string[];
    /** The provider behaves differently when the variable names the default path than when unset. */
    readonly leave_default_unset?: boolean;
    /** Each other folder setting that the login needs, with its folder below the home. */
    readonly account_folders?: Readonly<Record<string, string>>;
  };
  /**
   * `several` needs proof that the whole login stays in the folder of `home` and
   * `account_folders`, on Linux and on a Mac. If it can be in a keychain entry or a fixed
   * folder, two logins mix. Then, or without proof, say `one`.
   */
  readonly accounts: 'one' | 'several';
  /** Absent: the program has no modes here, and it can ask. */
  readonly access?: DriverAccess;
  readonly launcher_environment_names: readonly string[];
  /**
   * Settings that every conversation starts with, whichever agent it runs, because each agent can
   * also start this program from its shell.
   */
  readonly conversation_environment?: Readonly<Record<string, string>>;
  /** The first argument of the background service of this program, and others that only it has. */
  readonly shared_service_arguments?: readonly string[];
  /** Variables with these prefixes are the driver's own and never stored per environment. */
  readonly reserved_environment_prefixes?: readonly string[];
  /** The oldest CLI that has a native feature Regular Staff consumes. No floor: no check. */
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
  /** It says when it shortened a conversation. Without this, nobody knows what it still has. */
  readonly reports_compaction?: true;
  /** What the memory of Regular Staff knows about this agent. Absent: the person chooses the models. */
  readonly memory?: {
    /** GBrain can create personal pages with this setup target in an isolated home. */
    readonly personal_setup_target?: string;
    /** Words in the names of the models. The newest model with the word is the default. */
    readonly small_model_family: string;
    readonly middle_model_family: string;
    readonly deep_model_family?: string;
    /**
     * Somebody tried this agent with a question and with the tools of the memory: it had no shell, no
     * file and no other connection. Without this, no row of the memory offers it.
     */
    readonly works_without_other_tools?: true;
    /** The small model may take facts from notes. GBrain tested this for few models. */
    readonly small_model_takes_facts?: boolean;
    /**
     * Another program can start this agent for one question. These arguments keep the questions
     * out of the sessions of the person.
     */
    readonly one_question_arguments?: readonly string[];
    /**
     * What one question costs beside its own text: the instructions of the agent and a page of
     * answer. Measured, and shown to the person as “about”.
     */
    readonly tokens_beside_question?: number;
  };
  readonly status_recipe: ProbeRecipe;
  /** The kind that this agent takes on a machine without a sign-in of its own. Absent: none. */
  readonly home_sign_in?: HomeSignInKind;
  readonly sign_in?: SignInRecipe;
  readonly sign_out?: SignOutRecipe;
  /** One more sentence that a person reads before `sign_out`. */
  readonly sign_out_warning?: string;
  /**
   * What `sign_out` ends when a person removes an added account. Absent: the removal only deletes
   * the login folder. Say `every_login` only with proof, because the person then reads no warning.
   */
  readonly removal_sign_out?: {
    readonly ends: 'every_login' | 'some_logins';
    /**
     * Each file in the login folder that `sign_out` can read a login from or change. If one is a
     * link, it can be the login of the person, so no sign-out runs.
     */
    readonly login_files: readonly string[];
    /** One more sentence that a person reads before the removal. */
    readonly warning?: string;
  };
}
