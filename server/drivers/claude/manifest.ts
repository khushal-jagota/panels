import type { DriverManifest } from '../core/manifest.ts';
import { claude_offered_models } from './models.ts';

const SDK = 'server/node_modules/@anthropic-ai/claude-agent-sdk';

export const claude_manifest: DriverManifest = {
  executable: {
    name: 'claude',
    override_environment_name: 'REGULAR_STAFF_CLAUDE_EXECUTABLE',
    ignored_override_path: 'agent_backends/node_modules/@anthropic-ai/claude-code/bin/claude.exe',
  },
  home: {
    environment_name: 'CLAUDE_CONFIG_DIR',
    default_path: '~/.claude',
    isolated_directory_name: 'claude',
    skills: { directory: 'skills', form: 'links' },
    // With CLAUDE_CONFIG_DIR set, Claude reads its account from another file than a terminal does.
    leave_default_unset: true,
  },
  mcp_config: {
    program_name: 'Claude Code',
    old_copy: 'off',
    files: ['.claude.json'],
    account_home_files: ['.claude.json'],
    format: 'json',
    server_paths: ['mcpServers'],
    project_servers: { root: 'projects', nested_key: 'mcpServers' },
    project_dir_files: {
      dirs_root: 'projects',
      files: ['.mcp.json'],
      format: 'json',
      server_paths: ['mcpServers'],
    },
    headers_helper_field: 'headersHelper',
    env_syntax: 'dollar_brace',
    strip_login_keys: ['oauth'],
  },
  // The login is in `.credentials.json`. On a Mac, a keychain entry that is named for the folder.
  accounts: 'several',
  access: {
    name: 'Claude Code',
    // The IDs are the permission modes of Claude Code.
    modes: [
      {
        id: 'default',
        label: 'Manual',
        detail:
          'Asks before each file change, and before it leaves its own folder or uses the internet.',
        acts: 'asks',
        needs_sandbox: true,
      },
      {
        id: 'acceptEdits',
        label: 'Accept edits',
        detail:
          'Changes files in its own folder. Asks before it leaves the folder or uses the internet.',
        acts: 'asks',
        needs_sandbox: true,
      },
      {
        id: 'auto',
        label: 'Auto',
        detail: 'Its own safety check decides. It asks you only after many blocked steps.',
        acts: 'asks',
      },
      {
        id: 'bypassPermissions',
        label: 'Bypass permissions',
        detail: 'No questions, except before a few very harmful deletions.',
        acts: 'free',
      },
    ],
    starts_with: 'bypassPermissions',
  },
  launcher_environment_names: ['REGULAR_STAFF_CLAUDE_EXECUTABLE', 'ANTHROPIC_API_KEY'],
  shared_service_arguments: ['daemon', 'run', '--origin'],
  install: {
    release_check: true,
    admission_environment: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    release_files: [SDK + '/package.json'],
    darwin_path_executable: true,
    // The app always passes the SDK the Claude it found, so the SDK never looks up its own copy.
    pruned_paths: ['darwin-arm64', 'linux-x64', 'linux-x64-musl'].map((name) => `${SDK}-${name}`),
  },
  account_install: {
    kind: 'npm',
    package: '@anthropic-ai/claude-code',
    runs_own_script: true,
    tells_progress: true,
  },
  reports_compaction: true,
  memory: {
    small_model_family: 'haiku',
    middle_model_family: 'sonnet',
    deep_model_family: 'opus',
    works_without_other_tools: true,
    small_model_takes_facts: true,
    one_question_arguments: ['--no-session-persistence'],
    tokens_beside_question: 6_700,
  },
  status_recipe: {
    executable_name: 'claude',
    missing_binary_diagnosis: '`claude` is not installed or not on PATH.',
    identity_arguments: ['auth', 'status', '--json'],
    login_command: 'claude auth login',
    registry_package_name: '@anthropic-ai/claude-code',
    homebrew_packages: ['claude-code', 'claude-code@latest'],
    native_path_marker: '/.local/share/claude/versions/',
    native_update_command: ['claude', 'update'],
    native_update_beside_active_files: true,
    manual_only_detail: 'Update this copy of Claude Code with its installer on this machine.',
  },
  // https://platform.claude.com/docs/en/manage-claude/api-keys
  home_sign_in: {
    company: 'Claude',
    page: 'https://platform.claude.com/keys/api-keys',
    pays: 'use',
    test: {
      address: 'https://api.anthropic.com/v1/models?limit=1000',
      key_header: 'x-api-key',
      headers: { 'anthropic-version': '2023-06-01' },
      refused: [{ status: 401 }, { status: 400, says: 'not scoped to a workspace' }],
    },
    models: claude_offered_models,
  },
  sign_in: {
    kind: 'command',
    arguments: ['auth', 'login'],
    link: /https:\/\/claude\.ai\/oauth\/authorize\?\S+/,
    paste: { kind: 'code', browser_can_finish: true },
  },
  sign_out: {
    kind: 'command',
    arguments: ['auth', 'logout'],
    // It is in the program (2.1.354). Claude deletes its own copy of the login anyway.
    unconfirmed: /didn.t confirm the login was revoked/,
  },
  removal_sign_out: {
    ends: 'every_login',
    // Both names are in the program (2.1.354). It keeps the account of the login in the second one.
    login_files: ['.credentials.json', '.claude.json'],
  },
};
