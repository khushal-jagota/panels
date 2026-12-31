import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const factory_droid_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('factory_droid'),
  client: {
    label: 'Factory Droid',
    account_name: 'Factory',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#ef732b',
  },
  manifest: {
    executable: { name: 'droid', override_environment_name: 'REGULAR_STAFF_DROID_EXECUTABLE' },
    home: {
      environment_name: 'FACTORY_HOME_OVERRIDE',
      default_path: '~',
      isolated_directory_name: 'droid',
      skills: { directory: '.factory/skills', form: 'links' },
    },
    mcp_config: {
      program_name: 'Factory Droid',
      old_copy: 'refused',
      project_dir_files: {
        files: ['.factory/mcp.json'],
        format: 'json',
        server_paths: ['mcpServers'],
      },
      files: ['.factory/mcp.json'],
      format: 'json',
      server_paths: ['mcpServers'],
      env_syntax: 'dollar_brace_strict',
      strip_login_keys: ['oauth'],
    },
    // The login is in `.factory/`. An added account keeps its key there too, not in the keychain.
    accounts: 'several',
    launcher_environment_names: ['REGULAR_STAFF_DROID_EXECUTABLE'],
    reserved_environment_prefixes: ['DROID_', 'FACTORY_'],
    account_install: { kind: 'npm', package: 'droid' },
    status_recipe: {
      executable_name: 'droid',
      missing_binary_diagnosis:
        'Install Factory Droid and put `droid` on PATH or set REGULAR_STAFF_DROID_EXECUTABLE.',
      identity_arguments: null,
      login_command: 'droid',
      registry_package_name: 'droid',
      homebrew_packages: ['droid'],
      native_path_marker: '/.local/bin/droid',
      native_update_command: ['droid', 'update'],
      manual_only_detail: 'Update Factory Droid on the machine that runs it.',
    },
    // droid signs in from its terminal app, then goes on to its main screen.
    sign_in: {
      kind: 'command',
      arguments: [],
      terminal: true,
      answers: [{ prompt: />\s*Login/, send: '' }],
      link: /https:\/\/auth\.factory\.ai\/device\S*/,
      code: /enter code\s+([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/,
      keeps_running: true,
    },
    sign_out: { kind: 'acp', arguments: ['exec', '--output-format', 'acp-daemon'] },
    // No `removal_sign_out`: nobody proved that this logout ends the login at Factory.
    home_sign_in: {
      company: 'Factory',
      page: 'https://app.factory.ai/settings/api-keys',
      pays: null,
      environment_name: 'FACTORY_API_KEY',
      test: {
        address: 'https://api.factory.ai/api/cli/whoami',
        refused: [{ status: 400, says: 'Invalid api key' }, { status: 401 }],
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
