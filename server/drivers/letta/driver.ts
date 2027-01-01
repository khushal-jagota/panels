import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';

export const letta_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('letta'),
  client: {
    label: 'Letta Code',
    installed_by_person: {
      how: 'Install the CLI in a terminal on {machine}. It runs with Ollama, so {machine} needs Ollama and a model.',
      page: 'https://github.com/letta-ai/letta-code',
    },
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#d97745',
  },
  manifest: {
    executable: { name: 'letta', override_environment_name: 'REGULAR_STAFF_LETTA_EXECUTABLE' },
    home: {
      environment_name: 'LETTA_CONFIG_DIR',
      default_path: '~/.letta',
      isolated_directory_name: 'letta',
      skills: { directory: 'skills', form: 'links' },
      driver_folders: ['panels-sessions', 'panels-unresolved'],
    },
    mcp_config: {
      program_name: 'Letta Code',
      old_copy: 'not_loaded',
      files: ['settings.json'],
      format: 'json',
      server_paths: [],
      agent_list_servers: { list_key: 'agents', name_key: 'name', servers_key: 'mcpServers' },
      env_syntax: 'dollar_brace_upper',
      list_entries: true,
    },
    // Regular Staff has no sign-in for Letta.
    accounts: 'one',
    access: {
      modes: [
        {
          id: 'standard',
          label: 'Standard',
          detail: 'Asks before file changes and commands.',
          acts: 'asks',
        },
        { id: 'unrestricted', label: 'Unrestricted', detail: 'No questions.', acts: 'free' },
      ],
      starts_with: 'standard',
    },
    launcher_environment_names: ['REGULAR_STAFF_LETTA_EXECUTABLE', 'OLLAMA_BASE_URL'],
    reserved_environment_prefixes: ['LETTA_'],
    cli_floor: {
      minimum_version: '0.34.98',
      feature: 'Local headless sessions with identity before input',
      version_pattern: /^(\d+\.\d+\.\d+) \(Letta Code\)$/,
    },
    status_recipe: {
      executable_name: 'letta',
      missing_binary_diagnosis:
        'Install Letta Code and put `letta` on PATH or set REGULAR_STAFF_LETTA_EXECUTABLE.',
      identity_arguments: null,
      login_command: null,
      registry_package_name: '@letta-ai/letta-code',
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update Letta Code on the machine that runs it.',
    },
    // No sign-in recipe: Regular Staff runs Letta in local mode with Ollama, and its card cannot
    // say whether an account is signed in.
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: {
    sessions: {
      supportsModelSwitchInSession: false,
      requiresVerifiedResume: true,
      fixesAccessAtStart: true,
    },
    turns: {
      supportsActiveSteering: false,
      requiresCancellationResult: true,
      wakesOnBackgroundCompletion: false,
    },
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
