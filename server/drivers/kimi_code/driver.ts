import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const kimi_code_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('kimi_code'),
  client: {
    label: 'Kimi Code CLI',
    account_name: 'Kimi',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#3979fb',
  },
  manifest: {
    executable: { name: 'kimi', override_environment_name: 'REGULAR_STAFF_KIMI_EXECUTABLE' },
    home: {
      environment_name: 'KIMI_CODE_HOME',
      default_path: '~/.kimi-code',
      isolated_directory_name: 'kimi-code',
      skills: { directory: 'skills', form: 'links' },
    },
    mcp_config: {
      program_name: 'Kimi Code',
      old_copy: 'off',
      project_dir_files: {
        files: ['.kimi-code/mcp.json'],
        format: 'json',
        server_paths: ['mcpServers'],
      },
      files: ['mcp.json'],
      format: 'json',
      server_paths: ['mcpServers'],
      bearer_env_field: 'bearerTokenEnvVar',
      env_syntax: 'literal',
    },
    // The login is in `credentials/`.
    accounts: 'several',
    launcher_environment_names: ['REGULAR_STAFF_KIMI_EXECUTABLE'],
    reserved_environment_prefixes: ['KIMI_'],
    cli_floor: {
      minimum_version: '2.9.0',
      feature:
        'ACP turn errors from Kimi Code CLI. Replace legacy Kimi CLI with @moonshot-ai/kimi-code',
      version_pattern: /^(\d+\.\d+\.\d+)$/,
    },
    // Its npm package needs a newer Node than a release carries.
    account_install: {
      kind: 'script',
      address: 'https://code.kimi.com/kimi-code/install.sh',
      environment: { KIMI_NO_MODIFY_PATH: '1' },
      program: '.kimi-code/bin/kimi',
      vendor_path: '.kimi-code/bin/kimi',
      needs: ['curl'],
    },
    status_recipe: {
      executable_name: 'kimi',
      missing_binary_diagnosis:
        'Install Kimi Code CLI 2.9.0 or later and put `kimi` on PATH or set REGULAR_STAFF_KIMI_EXECUTABLE.',
      identity_arguments: null,
      login_command: 'kimi login',
      registry_package_name: '@moonshot-ai/kimi-code',
      native_path_marker: ['/.local/bin/kimi', '/.kimi-code/bin/kimi'],
      native_update_command: ['kimi', 'upgrade', '-y'],
      manual_only_detail: 'Update Kimi Code CLI on the machine that runs it.',
    },
    sign_in: {
      kind: 'command',
      confirms_on_exit: true,
      arguments: ['login'],
      link: /https:\/\/www\.kimi\.(?:ai|com)\/code\/authorize_device\S*/,
      code: /enter code: ([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/i,
    },
    // The CLI has no logout command. Its ACP server offers logout.
    sign_out: { kind: 'acp', arguments: ['acp'] },
    removal_sign_out: {
      ends: 'some_logins',
      // MoonshotAI/kimi-code: `packages/account/src/toolkit.ts` and `storage.ts`.
      login_files: ['credentials/kimi-code.json'],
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
