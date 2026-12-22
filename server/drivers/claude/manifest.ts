/** Claude's static facts. */
import type { DriverManifest } from '../core/manifest.ts';

const SDK = 'server/node_modules/@anthropic-ai/claude-agent-sdk';

export const claude_manifest: DriverManifest = {
  executable: {
    name: 'claude',
    override_environment_name: 'PLAN_CLAUDE_EXECUTABLE',
    // The retired bundled copy.
    ignored_override_path: 'agent_backends/node_modules/@anthropic-ai/claude-code/bin/claude.exe',
  },
  home: {
    environment_name: 'CLAUDE_CONFIG_DIR',
    default_path: '~/.claude',
    isolated_directory_name: 'claude',
    // With CLAUDE_CONFIG_DIR set, Claude reads its account from another file than a terminal does.
    leave_default_unset: true,
  },
  launcher_environment_names: ['PLAN_CLAUDE_EXECUTABLE', 'ANTHROPIC_API_KEY'],
  install: {
    release_check: true,
    admission_environment: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    release_files: [SDK + '/package.json'],
    darwin_path_executable: true,
    // The app always passes the SDK the Claude it found, so the SDK never looks up its own copy.
    pruned_paths: ['darwin-arm64', 'linux-x64', 'linux-x64-musl'].map((name) => `${SDK}-${name}`),
  },
  account_install: { kind: 'npm', package: '@anthropic-ai/claude-code', runs_own_script: true },
  read_only_prompt_arguments: [
    '--print',
    // Restricted mode ignores settings files, so no hook from the checkout runs. Only tools that
    // read exist in the session, no MCP server loads, and nothing may ask for more.
    '--restricted',
    '--tools',
    'Read,Grep,Glob',
    '--permission-mode',
    'dontAsk',
    '--strict-mcp-config',
    '--no-session-persistence',
    '--disable-slash-commands',
    '--output-format',
    'text',
  ],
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
  // `auth login` prints a short claude.ai link and reads the code Anthropic's page shows.
  sign_in: {
    kind: 'command',
    arguments: ['auth', 'login'],
    link: /https:\/\/claude\.ai\/oauth\/authorize\?\S+/,
    paste: { kind: 'code' },
  },
  sign_out: { kind: 'command', arguments: ['auth', 'logout'] },
};
