import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';
import { CHATGPT_PAGE } from '../core/own_program.ts';
import type { HomeProgram, OwnProgramSignIn } from '../core/own_program.ts';

const METHOD = 'chatgpt-token-sharing';
interface Login {
  readonly id: string;
  readonly value: {
    readonly methodID?: string;
    readonly access: string;
    readonly expires: number;
    readonly metadata?: { readonly email?: string };
  };
}
/** OpenCode renews the token here, if less than 5 minutes are left. */
async function login({ run }: HomeProgram): Promise<Login | undefined> {
  const logins = JSON.parse(await run('auth', 'export', 'openai', '--standalone')) as Login[];
  return logins.find(({ value }) => value.methodID === METHOD);
}
const opencode_home_program: OwnProgramSignIn = {
  kind: 'own_program',
  company: 'ChatGPT',
  minimum_version: '2.6.7',
  sign_in: {
    kind: 'command',
    confirms_on_exit: true,
    arguments: ['auth', 'login', 'openai', '--method', METHOD, '--standalone'],
    link: CHATGPT_PAGE,
  },
  async token(program) {
    const saved = await login(program);
    if (saved === undefined) throw new Error('OpenCode has no ChatGPT login.');
    const { access, expires, metadata } = saved.value;
    return { secret: access, ends_at_ms: expires, account_label: metadata?.email ?? null };
  },
  async sign_out(program) {
    const saved = await login(program);
    if (saved) await program.run('auth', 'logout', 'openai', saved.id, '--standalone');
  },
  offered: (model) => ({ ...model, model_id: `openai/${model.model_id}` }),
};

export const opencode_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('opencode'),
  client: {
    label: 'OpenCode',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#78716c',
  },
  manifest: {
    executable: {
      name: 'opencode',
      override_environment_name: 'REGULAR_STAFF_OPENCODE_EXECUTABLE',
    },
    home: {
      environment_name: 'OPENCODE_CONFIG_DIR',
      default_path: '~/.config/opencode',
      isolated_directory_name: 'opencode',
      skills: { directory: 'skills', form: 'links' },
      account_folders: {
        XDG_CONFIG_HOME: 'xdg-config',
        XDG_DATA_HOME: 'xdg-data',
        XDG_STATE_HOME: 'xdg-state',
        XDG_CACHE_HOME: 'xdg-cache',
      },
    },
    mcp_config: {
      program_name: 'OpenCode',
      old_copy: 'off',
      project_dir_files: {
        files: [
          'opencode.json',
          'opencode.jsonc',
          '.opencode/opencode.json',
          '.opencode/opencode.jsonc',
        ],
        format: 'jsonc',
        server_paths: ['mcp.servers', 'mcp'],
      },
      files: ['opencode.json', 'opencode.jsonc'],
      format: 'jsonc',
      server_paths: ['mcp.servers', 'mcp'],
      env_syntax: 'env_brace',
      strip_login_keys: ['oauth'],
    },
    // Below the data root, the login is in `opencode/opencode.db`, or in `opencode/auth.json` for OpenCode 1.
    accounts: 'several',
    launcher_environment_names: ['REGULAR_STAFF_OPENCODE_EXECUTABLE', 'OPENCODE_CONFIG'],
    shared_service_arguments: ['serve', '--service'],
    reserved_environment_prefixes: ['OPENCODE_'],
    account_install: {
      kind: 'npm',
      package: '@opencode/cli',
      runs_own_script: true,
      vendor_path: '.opencode/bin/opencode',
    },
    status_recipe: {
      executable_name: 'opencode',
      missing_binary_diagnosis: 'Install OpenCode and put `opencode` on PATH.',
      identity_arguments: null,
      login_command: 'opencode auth login',
      registry_package_name: '@opencode/cli',
      other_registry_packages: ['opencode-ai'],
      homebrew_packages: ['opencode', 'opencode-v2'],
      native_path_marker: '/.opencode/bin/opencode',
      native_update_command: ['opencode', 'upgrade'],
      manual_only_detail: 'Update OpenCode on the machine that runs it.',
    },
    home_sign_in: opencode_home_program,
    sign_in: {
      kind: 'command',
      confirm_model_prefix: 'openai/',
      // Without `--standalone`, OpenCode 2 leaves a background service running after its login.
      arguments: ['auth', 'login', 'openai', '--method', 'chatgpt-headless', '--standalone'],
      // OpenCode 1, the `opencode-ai` package.
      older_arguments: ['auth', 'login', '-p', 'openai', '-m', 'ChatGPT Pro/Plus (headless)'],
      link: /https:\/\/auth\.openai\.com\/codex\/device\b/,
      code: /Enter code: ([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/,
    },
    sign_out: {
      kind: 'each_saved_login',
      // At its first start, OpenCode 2 takes over the logins of OpenCode 1.
      list_arguments: ['auth', 'list', '--standalone'],
      arguments: ['auth', 'logout', 'openai', '{login}', '--standalone'],
      // OpenCode 1 refuses `--standalone`.
      older_arguments: ['auth', 'logout', 'openai'],
    },
    removal_sign_out: {
      ends: 'some_logins',
      // `configuration.ts` has the source of the first one. OpenCode 2 keeps its logins in the
      // database: `packages/cli/src/database-path.ts` and `packages/core/src/credential.ts`.
      login_files: ['xdg-data/opencode/auth.json', 'xdg-data/opencode/opencode.db'],
    },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: ACP_CHILD_CAPABILITIES,
  config: NO_DRIVER_CONFIG,
  plan_selection_transition: acp_selection_transition,
  async create(input, host) {
    return (await import('./runtime.ts')).create_instance(input, host);
  },
  async executor() {
    return (await import('./runtime.ts')).executor;
  },
};
