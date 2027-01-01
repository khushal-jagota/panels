import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const qoder_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('qoder'),
  client: {
    label: 'Qoder CLI',
    account_name: 'Qoder',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#18a878',
  },
  manifest: {
    executable: { name: 'qoder', override_environment_name: 'REGULAR_STAFF_QODER_EXECUTABLE' },
    home: {
      environment_name: 'QODER_CONFIG_DIR',
      default_path: '~/.qoder',
      isolated_directory_name: 'qoder',
      skills: { directory: 'skills', form: 'links' },
    },
    mcp_config: {
      program_name: 'Qoder',
      old_copy: 'off',
      project_dir_files: {
        files: ['.qoder/settings.json', '.qoder/settings.local.json'],
        format: 'jsonc',
        server_paths: ['mcpServers'],
      },
      files: ['settings.json'],
      format: 'jsonc',
      server_paths: ['mcpServers'],
      env_syntax: 'unproven',
      managed_gateway_field: 'qoder_url',
    },
    // The login is in `.auth/user`.
    accounts: 'several',
    launcher_environment_names: ['REGULAR_STAFF_QODER_EXECUTABLE'],
    reserved_environment_prefixes: ['QODER_'],
    account_install: {
      kind: 'npm',
      package: '@qoder-ai/qodercli',
      vendor_path: '.qoder/bin/qoder',
    },
    status_recipe: {
      executable_name: 'qoder',
      missing_binary_diagnosis: 'Install Qoder CLI and put `qoder` on PATH.',
      identity_arguments: null,
      login_command: 'qoder login',
      registry_package_name: '@qoder-ai/qodercli',
      native_path_marker: ['/.qoder/bin/qoder', '/.qoder/bin/qodercli/', '/.local/bin/qoder'],
      native_update_command: ['qoder', 'update'],
      manual_only_detail: 'Update Qoder CLI on the machine that runs it.',
    },
    // No logout command and no ACP logout.
    sign_in: {
      kind: 'command',
      arguments: ['login'],
      link: /https:\/\/qoder\.com\/device\/\S+/,
    },
    // The documents name no test. Qoder itself starts with this exchange.
    home_sign_in: {
      company: 'Qoder',
      page: 'https://qoder.com/account/integrations',
      pays: null,
      environment_name: 'QODER_PERSONAL_ACCESS_TOKEN',
      test: {
        address: 'https://openapi.qoder.sh/api/v1/jobToken/exchange',
        body: (personal_token) => ({ personal_token }),
        refused: [{ status: 401 }],
      },
      models: { auto: 'Auto' },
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
