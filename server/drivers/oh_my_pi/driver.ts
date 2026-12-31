import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { openai_key } from '../core/openai_key.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const oh_my_pi_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('oh_my_pi'),
  client: {
    label: 'Oh My Pi',
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#0d8278',
  },
  manifest: {
    executable: { name: 'omp', override_environment_name: 'REGULAR_STAFF_OMP_EXECUTABLE' },
    home: {
      environment_name: 'REGULAR_STAFF_OMP_HOME',
      default_path: '~/.omp/agent',
      isolated_directory_name: 'omp',
      skills: { directory: 'skills', form: 'links' },
    },
    mcp_config: {
      program_name: 'Oh My Pi',
      old_copy: 'not_loaded',
      files: ['mcp.json'],
      extra_file_globs: [{ base: 'account_home', pattern: '.omp/profiles/*/agent/mcp.json' }],
      format: 'json',
      server_paths: ['mcpServers'],
      bang_command_values: true,
      env_syntax: 'dollar_brace',
    },
    // The login is in `agent.db`. For an added account, no key of the keychain encrypts it.
    accounts: 'several',
    launcher_environment_names: ['REGULAR_STAFF_OMP_EXECUTABLE'],
    reserved_environment_prefixes: ['OMP_'],
    account_install: {
      kind: 'script',
      address: 'https://omp.sh/install',
      arguments: ['--binary'],
      program: '.local/bin/omp',
      needs: ['curl', 'openssl'],
    },
    home_sign_in: openai_key,
    status_recipe: {
      executable_name: 'omp',
      missing_binary_diagnosis:
        'Install Oh My Pi and put `omp` on PATH or set REGULAR_STAFF_OMP_EXECUTABLE.',
      identity_arguments: null,
      login_command: null,
      registry_package_name: '@oh-my-pi/pi-coding-agent',
      homebrew_packages: ['omp'],
      native_path_marker: '/.local/bin/omp',
      native_update_command: ['omp', 'update'],
      manual_only_detail: 'Update Oh My Pi on the machine that runs it.',
    },
    // The menu number moves between versions, so the answer reads it off the menu.
    // omp has no logout command, and its login store is encrypted.
    sign_in: {
      kind: 'command',
      arguments: ['login'],
      answers: [
        {
          prompt: /(\d+)\. ChatGPT Plus\/Pro \(Codex, headless\/device\)[\s\S]*?Enter number/,
          send: '$1',
        },
      ],
      link: /https:\/\/auth\.openai\.com\/codex\/device\b/,
      code: /Enter code: ([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/,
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
