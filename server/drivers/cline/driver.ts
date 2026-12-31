import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';

export const cline_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('cline'),
  client: {
    label: 'Cline',
    installed_by_person: {
      how: 'Install the CLI in a terminal on {machine}. Cline then needs a local model or a ChatGPT login.',
      page: 'https://docs.cline.bot/cline-cli/overview',
    },
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#2863b8',
  },
  manifest: {
    executable: { name: 'cline', override_environment_name: 'REGULAR_STAFF_CLINE_EXECUTABLE' },
    home: {
      environment_name: 'CLINE_DIR',
      default_path: '~/.cline',
      isolated_directory_name: 'cline',
      skills: { directory: 'skills', form: 'links' },
      driver_folders: ['panels-local-models'],
    },
    mcp_config: {
      program_name: 'Cline',
      old_copy: 'stays',
      files: ['data/settings/cline_mcp_settings.json'],
      format: 'json',
      server_paths: ['mcpServers'],
      env_syntax: 'unproven',
      strip_login_keys: ['oauth'],
      nested_transport: true,
    },
    // Cline ends its own accounts on 15 January 2027.
    accounts: 'one',
    launcher_environment_names: ['REGULAR_STAFF_CLINE_EXECUTABLE'],
    reserved_environment_prefixes: ['CLINE_'],
    // Cline runs in the process that starts it, not in a background process that outlives it.
    conversation_environment: { CLINE_SESSION_BACKEND_MODE: 'local' },
    shared_service_arguments: ['--cline-hub-daemon'],
    account_install: { kind: 'npm', package: 'cline' },
    status_recipe: {
      executable_name: 'cline',
      missing_binary_diagnosis:
        'To install Cline, run `npm install -g cline` on the machine that runs it.',
      identity_arguments: null,
      login_command: 'cline local',
      registry_package_name: 'cline',
      homebrew_packages: ['cline'],
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Cline on the machine that runs it.',
    },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: {
    ...ACP_CHILD_CAPABILITIES,
    sessions: { ...ACP_CHILD_CAPABILITIES.sessions, requiresVerifiedResume: true },
  },
  config: NO_DRIVER_CONFIG,
  plan_selection_transition: ({ current, target }) =>
    current.model === target.model ? { type: 'apply_on_next_turn' } : { type: 'restart_session' },
  async create(input, host) {
    return (await import('./runtime.ts')).create_instance(input, host);
  },
  async executor() {
    return (await import('./runtime.ts')).executor;
  },
};
