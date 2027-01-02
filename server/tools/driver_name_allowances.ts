/** Every place outside a driver's own package that names it, and the stage that removes it. */
import type { DriverImportAllowance, DriverNameAllowance } from './check_driver_names.ts';

export const DRIVER_NAME_ALLOWANCES: readonly DriverNameAllowance[] = [
  {
    path: 'server/conversation/snapshot/account_folder.ts',
    driver_kind: 'installed_acp',
    reason: 'It moves the folder on the disk that this driver made under an older name.',
    until: 'Permanent',
  },
  ...['claude', 'codex'].map((driver_kind) => ({
    path: 'server/executor/machine/skills/discovery.ts',
    driver_kind,
    reason: 'Setup looks in these skill folders even when the program is absent.',
    until: 'Permanent' as const,
  })),
  ...[
    'claude',
    'cline',
    'codex',
    'fx',
    'kilo',
    'letta',
    'maki',
    'mastracode',
    'opencode',
    'qoder',
    'vibe',
  ].map((driver_kind) => ({
    path: 'server/agent_access/program_settings.ts',
    driver_kind,
    reason:
      'One list of settings folders. Each sandbox needs all of them, also of programs without a driver.',
    until: 'Permanent' as const,
  })),
  {
    path: 'server/drivers/claude_cloud/',
    driver_kind: 'claude',
    reason: "Claude's cloud runs the program of Claude with its sign-in and its state.",
    until: 'Permanent',
  },
  {
    path: 'server/drivers/codex_cloud/',
    driver_kind: 'codex',
    reason: 'Codex Cloud runs the program of Codex with its sign-in, its models and its state.',
    until: 'Permanent',
  },
  {
    path: 'server/drivers/kilo/driver.ts',
    driver_kind: 'opencode',
    reason:
      'Kilo Code reads opencode.json and opencode.jsonc in its config folder for compatibility.',
    until: 'Permanent',
  },
  {
    path: 'server/drivers/cline/provider_choice.ts',
    driver_kind: 'codex',
    reason: "Cline's own ID for its ChatGPT provider is openai-codex. It is not the codex driver.",
    until: 'Permanent',
  },
  {
    path: 'server/drivers/cline/runtime.ts',
    driver_kind: 'codex',
    reason: "Cline's own ID for its ChatGPT provider is openai-codex. It is not the codex driver.",
    until: 'Permanent',
  },
  {
    path: 'server/packages/coding/',
    driver_kind: 'claude',
    reason:
      'A package suggests a tool for each Worker. Add uses the default of the home if that tool is not ready.',
    until: 'Permanent',
  },
  {
    path: 'server/packages/coding/',
    driver_kind: 'codex',
    reason:
      'A package suggests a tool for each Worker. Add uses the default of the home if that tool is not ready.',
    until: 'Permanent',
  },
  {
    path: 'server/drivers/grok_build/driver.ts',
    driver_kind: 'claude',
    reason: 'Grok Build also loads the servers in the file of Claude Code.',
    until: 'Permanent',
  },
  {
    path: 'server/drivers/oh_my_pi/driver.ts',
    driver_kind: 'pi_coding_agent',
    reason: 'Oh My Pi publishes its own npm package as @oh-my-pi/pi-coding-agent.',
    until: 'Permanent',
  },
  {
    path: 'server/drivers/oh_my_pi/runtime.ts',
    driver_kind: 'pi_coding_agent',
    name: 'PI_CODING_AGENT_DIR',
    reason:
      'Oh My Pi also reads PI_CODING_AGENT_DIR. Its child receives its own home in that variable.',
    until: 'Permanent',
  },
  {
    path: 'web/src/lib/usage/usageProviders.ts',
    driver_kind: 'grok_build',
    reason:
      'Historical grok usage keeps its label even without a Grok Build driver in the registry.',
    until: 'Permanent',
  },
  {
    path: 'server/environments/registry/store.ts',
    driver_kind: 'hermes_agent',
    reason:
      'The retired hermes_home field identifies obsolete environment manifests that require fresh preparation.',
    until: 'Permanent',
  },
  {
    path: 'server/tools/smoke/codex_peer.ts',
    driver_kind: 'codex',
    reason: 'The smoke drives a scripted Codex app-server peer.',
    until: 'Permanent',
  },
  {
    path: 'server/drivers/antigravity/runtime/allowance_usage.ts',
    driver_kind: 'claude',
    reason:
      "Google's Antigravity quota has a 'Claude and GPT' model-family window. That is the model vendor's family name, not the claude driver.",
    until: 'Permanent',
  },
  {
    path: 'server/drivers/antigravity/runtime/transcript_parser.ts',
    driver_kind: 'claude',
    reason:
      'agy records the Claude models Google serves by name and numeric model id, and the parser maps them to pricing names. These are model names, not the claude driver.',
    until: 'Permanent',
  },
  {
    path: 'server/files/logic/paths.ts',
    driver_kind: 'claude',
    reason:
      "The Chief's home has a .claude folder that the file route must never serve. It is a folder name on disk, not driver behavior.",
    until: 'Permanent',
  },
  {
    path: 'server/drivers/maki/driver.ts',
    driver_kind: 'codex',
    reason:
      "Its sign-in uses OpenAI's ChatGPT device login, whose page is auth.openai.com/codex/device and whose provider id names Codex. These are OpenAI's names, not the codex driver.",
    until: 'Permanent',
  },
  {
    path: 'server/drivers/mastracode/driver.ts',
    driver_kind: 'codex',
    reason:
      "Its sign-in uses OpenAI's ChatGPT device login, whose page is auth.openai.com/codex/device and whose provider id names Codex. These are OpenAI's names, not the codex driver.",
    until: 'Permanent',
  },
  {
    path: 'server/drivers/oh_my_pi/driver.ts',
    driver_kind: 'codex',
    reason:
      "Its sign-in uses OpenAI's ChatGPT device login, whose page is auth.openai.com/codex/device and whose provider id names Codex. These are OpenAI's names, not the codex driver.",
    until: 'Permanent',
  },
  {
    path: 'server/drivers/opencode/driver.ts',
    driver_kind: 'codex',
    reason:
      "Its sign-in uses OpenAI's ChatGPT device login, whose page is auth.openai.com/codex/device and whose provider id names Codex. These are OpenAI's names, not the codex driver.",
    until: 'Permanent',
  },
  {
    path: 'server/drivers/pi_coding_agent/driver.ts',
    driver_kind: 'codex',
    reason:
      "Its sign-in uses OpenAI's ChatGPT device login, whose page is auth.openai.com/codex/device and whose provider id names Codex. These are OpenAI's names, not the codex driver.",
    until: 'Permanent',
  },
  {
    path: 'server/github/logic/tools.ts',
    driver_kind: 'copilot',
    name: 'requestCopilotCodeReview',
    reason: "GitHub's own name for a change in its API, and not the copilot driver.",
    until: 'Permanent',
  },
  {
    path: 'server/wrapped/logic/strangers.ts',
    driver_kind: 'fx',
    reason: 'The packed counts hold these two letters by chance, and they name nothing.',
    until: 'Permanent',
  },
  {
    path: 'server/watches/guide.ts',
    driver_kind: 'claude',
    reason:
      'An agent copies the example, so it needs the name of a real model. The small agent runs only on these models.',
    until: 'Permanent',
  },
  ...['claude', 'codex'].map((driver_kind) => ({
    path: 'web/src/lib/wrapped/pictures.ts',
    driver_kind,
    reason:
      'A shared video tells a viewer without Regular Staff which programs can make their own page.',
    until: 'Permanent' as const,
  })),
];
export const DRIVER_IMPORT_ALLOWANCES: readonly DriverImportAllowance[] = [
  {
    path: 'server/drivers/claude_cloud/',
    driver_kind: 'claude',
    reason: "Claude's cloud runs the program of Claude with its sign-in and its state.",
    until: 'Permanent',
  },
  {
    path: 'server/drivers/codex_cloud/',
    driver_kind: 'codex',
    reason: 'Codex Cloud runs the program of Codex with its sign-in, its models and its state.',
    until: 'Permanent',
  },
];
