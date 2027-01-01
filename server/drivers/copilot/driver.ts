import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const copilot_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('copilot'),
  client: {
    label: 'GitHub Copilot CLI',
    account_name: 'GitHub',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#6741b8',
  },
  manifest: {
    executable: { name: 'copilot', override_environment_name: 'REGULAR_STAFF_COPILOT_EXECUTABLE' },
    home: {
      environment_name: 'COPILOT_HOME',
      default_path: '~/.copilot',
      isolated_directory_name: 'copilot',
      skills: { directory: 'skills', form: 'links' },
      driver_folders: ['panels-home'],
    },
    mcp_config: {
      program_name: 'GitHub Copilot',
      old_copy: 'off',
      files: ['mcp-config.json'],
      format: 'json',
      server_paths: ['mcpServers'],
      env_syntax: 'dollar_var',
    },
    // Copilot can keep its login in the keychain of the computer, outside this home.
    accounts: 'one',
    launcher_environment_names: [
      'REGULAR_STAFF_COPILOT_EXECUTABLE',
      'COPILOT_OFFLINE',
      'COPILOT_PROVIDERS_CONFIG',
      'COPILOT_MODEL',
    ],
    reserved_environment_prefixes: ['COPILOT_'],
    account_install: { kind: 'npm', package: '@github/copilot' },
    status_recipe: {
      executable_name: 'copilot',
      missing_binary_diagnosis: 'Install GitHub Copilot CLI and put `copilot` on PATH.',
      identity_arguments: null,
      login_command: 'copilot login',
      registry_package_name: '@github/copilot',
      homebrew_packages: ['copilot-cli'],
      native_path_marker: '/.local/bin/copilot',
      native_update_command: ['copilot', 'update'],
      manual_only_detail: 'Update GitHub Copilot CLI on the machine that runs it.',
    },
    // A plain pipe cannot answer whether to keep the token in a file when no keyring exists.
    sign_in: {
      kind: 'command',
      arguments: ['login', '--device-code'],
      terminal: true,
      answers: [{ prompt: /plain[- ]?text/i, send: 'y' }],
      link: /https:\/\/github\.com\/login\/device\b/,
      code: /code ([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/,
    },
    sign_out: { kind: 'acp', arguments: ['--acp', '--stdio'] },
    // The key is good without the right for Copilot too. The link of the page sets that right.
    home_sign_in: {
      company: 'GitHub',
      page: 'https://github.com/settings/personal-access-tokens/new?name=Regular%20Staff&description=Copilot%20on%20your%20cloud%20computers&user_copilot_requests=read&expires_in=366',
      pays: 'plan',
      environment_name: 'COPILOT_GITHUB_TOKEN',
      test: {
        address: 'https://api.github.com/user',
        refused: [{ status: 401 }],
        end_header: 'github-authentication-token-expiration',
      },
      models: { auto: 'Auto' },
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
