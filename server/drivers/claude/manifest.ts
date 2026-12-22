/** Claude's static facts. */
import type { DriverManifest } from '../core/manifest.ts';

const MODULES = 'agent_backends/node_modules';
const CLAUDE_EXE = `${MODULES}/@anthropic-ai/claude-code/bin/claude.exe`;

export const claude_manifest: DriverManifest = {
  executable: {
    name: 'claude',
    override_environment_name: 'PLAN_CLAUDE_EXECUTABLE',
    // The retired bundled copy.
    ignored_override_path: CLAUDE_EXE,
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
    admission_environment: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    npm_packages: ['@anthropic-ai/claude-code'],
    release_files: [
      `${MODULES}/@anthropic-ai/claude-code/package.json`,
      'server/node_modules/@anthropic-ai/claude-agent-sdk/package.json',
    ],
    darwin_path_executable: true,
    // The supported Linux runtime uses glibc.
    linux_pruned_paths: ['server/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64-musl'],
    // The executor always passes the SDK the Claude it found on PATH, so the SDK never
    // looks up its bundled copy. The Mac home keeps it for its admission proof.
    darwin_executor_pruned_paths: [
      'server/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64',
    ],
    admission_commands: [
      {
        systems: ['darwin', 'linux'],
        runner: 'node',
        path: `${MODULES}/@anthropic-ai/claude-code/cli-wrapper.cjs`,
        arguments: ['--version'],
      },
      ...[
        `${MODULES}/@anthropic-ai/claude-code-darwin-arm64/claude`,
        CLAUDE_EXE,
        'server/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude',
      ].map((path) => ({
        systems: ['darwin'] as const,
        runner: 'direct' as const,
        path,
        arguments: ['--version'],
      })),
      ...[`${MODULES}/@anthropic-ai/claude-code-linux-x64/claude`, CLAUDE_EXE].map((path) => ({
        systems: ['linux'] as const,
        runner: 'direct' as const,
        path,
        arguments: ['--version'],
      })),
      {
        systems: ['linux'],
        runtime_contracts: [2],
        runner: 'direct',
        path: 'server/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude',
        arguments: ['--version'],
      },
      {
        systems: ['linux'],
        runtime_contracts: [1],
        runner: 'direct',
        path: '.venv/lib/python3.12/site-packages/claude_agent_sdk/_bundled/claude',
        arguments: ['--version'],
      },
    ],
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
