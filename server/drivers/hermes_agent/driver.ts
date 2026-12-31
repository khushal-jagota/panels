import { ACP_CHILD_CAPABILITIES } from '../core/capabilities.ts';
import { NO_DRIVER_CONFIG, type AgentDriver } from '../core/driver.ts';
import { parse_driver_kind } from '../core/identity.ts';
import { acp_selection_transition } from '../core/selection.ts';

export const hermes_agent_driver: AgentDriver<null> = {
  driver_kind: parse_driver_kind('hermes_agent'),
  client: {
    label: 'Hermes Agent',
    account_name: 'Nous Research',
    installed_by_person: {
      how: 'Install it in a terminal on {machine}. On its page, use “Without Hermes Desktop”.',
      page: 'https://hermes-agent.nousresearch.com',
    },
    icon: { file: new URL('./icon.svg', import.meta.url), monochrome: true },
    accent_color: '#aa6026',
  },
  manifest: {
    executable: { name: 'hermes', override_environment_name: 'REGULAR_STAFF_HERMES_EXECUTABLE' },
    home: {
      environment_name: 'HERMES_HOME',
      default_path: '~/.hermes',
      isolated_directory_name: 'hermes',
      skills: { directory: 'skills', form: 'links' },
    },
    mcp_config: {
      program_name: 'Hermes Agent',
      old_copy: 'off',
      files: ['config.yaml'],
      format: 'yaml',
      server_paths: ['mcp_servers'],
      env_syntax: 'dollar_or_env_brace',
    },
    // The login is in `auth.json`.
    accounts: 'several',
    access: {
      modes: [
        {
          id: 'default',
          label: 'Ask before edits',
          detail:
            'Asks before file changes and risky commands. After one minute, it takes no answer as a no.',
          acts: 'asks',
        },
        {
          id: 'accept_edits',
          label: 'Accept Edits',
          detail: 'Changes files in its own folder. Asks for sensitive files and risky commands.',
          acts: 'asks',
        },
        {
          id: 'dont_ask',
          label: 'Don’t Ask',
          detail: 'Changes files anywhere. Asks for sensitive files and risky commands.',
          acts: 'asks',
        },
      ],
      starts_with: 'default',
    },
    launcher_environment_names: ['REGULAR_STAFF_HERMES_EXECUTABLE'],
    reserved_environment_prefixes: ['HERMES_'],
    // No account_install: it keeps its Python environment in its home, beside the person's own data.
    status_recipe: {
      executable_name: 'hermes',
      missing_binary_diagnosis:
        'To install Hermes Agent, run `curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash` on the machine that runs it.',
      identity_arguments: null,
      login_command: 'hermes setup',
      registry_package_name: null,
      homebrew_packages: ['hermes-agent'],
      native_path_marker: [
        '/.hermes/hermes-agent/.hermes/bin/hermes',
        '/.hermes/hermes-agent/venv/bin/hermes',
        '/.hermes/hermes-agent/.venv/bin/hermes',
        '/.local/bin/hermes',
      ],
      native_update_command: ['hermes', 'update', '--yes', '--no-gateway-restart'],
      manual_only_detail: 'Update Hermes Agent on the machine that runs it.',
    },
    sign_in: {
      kind: 'command',
      arguments: ['auth', 'add', 'nous', '--type', 'oauth', '--no-browser'],
      link: /https:\/\/portal\.nousresearch\.com\/\S*user_code=\S+/,
      code: /enter code: ([A-Z0-9]{4,5}-[A-Z0-9]{4,5})/,
    },
    sign_out: {
      kind: 'command',
      arguments: ['auth', 'logout', 'nous'],
      keeps_other_providers: true,
    },
    // The question before a removal names the agents that stop.
    sign_out_warning: 'Running Hermes Agent chats of this account stop.',
    removal_sign_out: {
      ends: 'some_logins',
      // NousResearch/hermes-agent: `hermes_cli/auth.py` and `hermes_cli/auth_nous.py`.
      login_files: ['auth.json', 'shared/nous_auth.json'],
    },
  },
  home_instructions_file: 'AGENTS.md',
  capabilities: {
    ...ACP_CHILD_CAPABILITIES,
    sessions: {
      ...ACP_CHILD_CAPABILITIES.sessions,
      requiresVerifiedResume: true,
      fixesAccessAtStart: true,
    },
    turns: { ...ACP_CHILD_CAPABILITIES.turns, permissionAskLimitSeconds: 60 },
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
