import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { openai_key } from '../core/openai_key.ts';

export const mastracode_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('mastracode'),
  client: {
    label: 'MastraCode',
    account_name: 'Mastra',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#258867',
  },
  manifest: {
    executable: {
      name: 'mastracode',
      override_environment_name: 'REGULAR_STAFF_MASTRACODE_EXECUTABLE',
    },
    home: {
      environment_name: 'MASTRA_APP_DATA_DIR',
      default_path: '~/.local/share/mastracode',
      isolated_directory_name: 'mastracode',
      skills: { directory: 'skills', form: 'links' },
      driver_folders: ['panels-sessions', 'panels-unresolved'],
    },
    mcp_config: {
      program_name: 'Mastra Code',
      old_copy: 'not_loaded',
      files: [],
      account_home_files: ['.mastracode/mcp.json'],
      format: 'json',
      server_paths: ['mcpServers'],
      env_syntax: 'dollar_brace',
    },
    // The login is in `auth.json`.
    accounts: 'several',
    access: {
      modes: [
        {
          id: 'yolo_off',
          label: 'YOLO off',
          detail: 'It cannot ask, so it skips what needs your yes.',
          acts: 'asks',
        },
        { id: 'yolo_on', label: 'YOLO on', detail: 'No questions.', acts: 'free' },
      ],
      starts_with: 'yolo_off',
      cannot_ask: true,
    },
    launcher_environment_names: ['REGULAR_STAFF_MASTRACODE_EXECUTABLE'],
    reserved_environment_prefixes: ['MASTRACODE_', 'MASTRA_'],
    cli_floor: {
      minimum_version: '0.52.1',
      feature: 'the MastraCode session and headless APIs',
      version_pattern: /^(\d+\.\d+\.\d+)$/,
    },
    account_install: { kind: 'npm', package: 'mastracode' },
    home_sign_in: openai_key,
    status_recipe: {
      executable_name: 'mastracode',
      missing_binary_diagnosis:
        'Install MastraCode and put `mastracode` on PATH or set REGULAR_STAFF_MASTRACODE_EXECUTABLE.',
      identity_arguments: null,
      login_command: null,
      registry_package_name: 'mastracode',
      native_path_marker: null,
      native_update_command: null,
      manual_only_detail: 'Update MastraCode on the machine that runs it.',
    },
    sign_in: {
      kind: 'command',
      confirms_on_exit: true,
      arguments: ['login'],
      answers: [
        { prompt: /(\d+)\. ChatGPT Plus\/Pro[\s\S]*?Choose an option/, send: '$1' },
        { prompt: /(\d+)\. Device code[\s\S]*?:/, send: '$1' },
      ],
      link: /https:\/\/auth\.openai\.com\/codex\/device\b/,
      code: /Enter code: ([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/,
    },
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
