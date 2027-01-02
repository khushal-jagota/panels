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
export type DriverMcpFormat = 'json' | 'jsonc' | 'toml' | 'yaml';
export type DriverMcpEnvSyntax =
  | 'dollar_brace'
  | 'dollar_var'
  | 'dollar_brace_strict'
  | 'dollar_brace_upper'
  | 'dollar_or_env_brace'
  | 'env_brace'
  | 'literal'
  | 'unproven';
/**
 * What a run of Regular Staff can do about one server in the files of the person. Try it with the
 * real program before you change it.
 * - `off`: the server does not start in that run.
 * - `refused`: it starts, and the program refuses each call of an agent.
 * - `tools_refused`: the same, but an agent can still read the documents that the server offers.
 * - `not_loaded`: our runs never load it.
 * - `stays`: there is no way.
 */
export type OldCopyWay = 'off' | 'refused' | 'tools_refused' | 'not_loaded' | 'stays';
export interface DriverMcpConfig {
  readonly program_name: string;
  readonly old_copy: OldCopyWay;
  /** Another name can stop the program from starting, so such a server stays on. */
  readonly switchable_names?: RegExp;
  /** File paths relative to the resolved driver home directory. */
  readonly files: readonly string[];
  /** File paths relative to the account home directory when the home env override is unset. */
  readonly account_home_files?: readonly string[];
  /** Extra file patterns under home or account_home (for example config.d/*.toml). */
  readonly extra_file_globs?: readonly {
    readonly base: 'home' | 'account_home';
    readonly pattern: string;
  }[];
  readonly format: DriverMcpFormat;
  /** Dot-separated paths to server maps or lists (e.g. ['mcpServers'] or ['mcp.servers', 'mcp']). */
  readonly server_paths: readonly string[];
  /** Project-scoped servers under a map keyed by project directory path. */
  readonly project_servers?: { readonly root: string; readonly nested_key: string };
  /** Files (such as .mcp.json) in the folder of a run, and in the folders that `dirs_root` lists. */
  readonly project_dir_files?: {
    readonly dirs_root?: string;
    readonly files: readonly string[];
    readonly format: DriverMcpFormat;
    readonly server_paths: readonly string[];
  };
  /** Files of other programs that this one also reads, relative to the account home. */
  readonly borrowed_files?: {
    readonly files: readonly string[];
    readonly format: DriverMcpFormat;
    readonly server_paths: readonly string[];
  };
  /** Per-agent server lists (e.g. Letta agents[].mcpServers). */
  readonly agent_list_servers?: {
    readonly list_key: string;
    readonly name_key: string;
    readonly servers_key: string;
  };
  readonly url_fields?: readonly string[];
  readonly headers_field?: string;
  readonly bearer_env_field?: string;
  readonly header_env_field?: string;
  readonly headers_helper_field?: string;
  readonly bang_command_values?: true;
  readonly env_syntax: DriverMcpEnvSyntax;
  /** Inline login/OAuth keys dropped immediately in machine code before anything sees them. */
  readonly strip_login_keys?: readonly string[];
  readonly managed_gateway_field?: string;
  readonly nested_transport?: true;
  readonly list_entries?: true;
}
export interface DriverManifest {
  readonly executable: {
    readonly name: string;
    readonly override_environment_name?: string;
    /** An override naming this path under REGULAR_STAFF_APP_ROOT is ignored: a retired bundled copy. */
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
  /** Declarative MCP server config locations and syntax for computer discovery. */
  readonly mcp_config?: DriverMcpConfig;
  /**
   * `several` needs proof that the whole login stays in the folder of `home` and
   * `account_folders`, on Linux and on a Mac. If it can be in a keychain entry or a fixed
   * folder, two logins mix. Then, or without proof, say `one`.
   */
  readonly accounts: 'one' | 'several';
  /** This driver uses the login folders of the named program. */
  readonly accounts_from?: string;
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
