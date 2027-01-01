import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const kilo_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('kilo'),
  client: {
    label: 'Kilo Code',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#e6c430',
  },
  manifest: {
    executable: { name: 'kilo', override_environment_name: 'REGULAR_STAFF_KILO_EXECUTABLE' },
    home: {
      environment_name: 'KILO_CONFIG_DIR',
      default_path: '~/.config/kilo',
      isolated_directory_name: 'kilo',
      skills: { directory: 'skills', form: 'links' },
    },
    mcp_config: {
      program_name: 'Kilo Code',
      old_copy: 'off',
      project_dir_files: {
        files: [
          'kilo.json',
          'kilo.jsonc',
          '.kilo/kilo.json',
          '.kilo/kilo.jsonc',
          'opencode.json',
          'opencode.jsonc',
        ],
        format: 'jsonc',
        server_paths: ['mcp'],
      },
      files: ['kilo.json', 'kilo.jsonc', 'config.json', 'opencode.json', 'opencode.jsonc'],
      format: 'jsonc',
      server_paths: ['mcp'],
      env_syntax: 'env_brace',
    },
    // On a Mac, Kilo keeps its account in one fixed folder that no setting moves.
    accounts: 'one',
    launcher_environment_names: ['REGULAR_STAFF_KILO_EXECUTABLE', 'KILO_CONFIG'],
    reserved_environment_prefixes: ['KILO_'],
    account_install: { kind: 'npm', package: '@kilocode/cli' },
    status_recipe: {
      executable_name: 'kilo',
      missing_binary_diagnosis: 'Install Kilo Code and put `kilo` on PATH.',
      identity_arguments: null,
      login_command: 'kilo auth login',
      registry_package_name: '@kilocode/cli',
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Kilo Code on the machine that runs it.',
    },
    sign_in: {
      kind: 'command',
      arguments: ['account', 'login', '--device'],
      link: /https:\/\/uts\.kiloapps\.io\/device\S*/,
      code: /Enter code: ([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/,
    },
    sign_out: { kind: 'command', arguments: ['account', 'logout'] },
    // No free request takes this key. Kilo checks it before it looks for the model.
    home_sign_in: {
      company: 'Kilo Code',
      page: 'https://app.kilo.ai/profile',
      pays: 'use',
      environment_name: 'KILO_API_KEY',
      test: {
        address: 'https://ai-gateway.kilo.ai/api/v1/chat/completions',
        body: () => ({ model: 'none/none', messages: [] }),
        works: [404],
        refused: [{ status: 401, says: 'invalid_token' }],
      },
      models: {
        'kilo/kilo-auto/balanced': 'Kilo Auto Balanced',
        'kilo/kilo-auto/frontier': 'Kilo Auto Frontier',
        'kilo/kilo-auto/efficient': 'Kilo Auto Efficient',
      },
    },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: {
    ...ACP_CHILD_CAPABILITIES,
    sessions: { ...ACP_CHILD_CAPABILITIES.sessions, requiresVerifiedResume: true },
  },
  config: NO_DRIVER_CONFIG,
  plan_selection_transition: acp_selection_transition,
  async create(input, host) {
    return (await import('./runtime.ts')).create_instance(input, host);
  },
  async executor() {
    return (await import('./runtime.ts')).executor;
  },
};
