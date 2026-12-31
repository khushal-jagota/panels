import { access, constants } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import type { Options, Settings } from '@anthropic-ai/claude-agent-sdk';
import { ALLOWED_STAFF_COMMANDS } from '../../../agent_access/allowed_commands.ts';
import { PROGRAM_SETTINGS, READ_ONLY_NAMES } from '../../../agent_access/program_settings.ts';
import { OWNERSHIP_FILE } from '../../../ticket_workspaces/contracts.ts';
import type { OwnedOneShotChildren } from '../../../lifecycle/contracts.ts';
import type { MissingSandboxTools } from '../../../conversation/snapshot/contracts.ts';
import { CLAUDE_PERMISSION_MODE } from './configuration.ts';

const TOOLS = [
  { program: 'bwrap', name: 'bubblewrap' },
  { program: 'socat', name: 'socat' },
];
const TRIAL_MS = 5_000;
const INSTALLERS = [
  { program: 'apt-get', command: 'sudo apt-get install' },
  { program: 'dnf', command: 'sudo dnf install' },
  { program: 'pacman', command: 'sudo pacman -S' },
  { program: 'zypper', command: 'sudo zypper install' },
];
type Environment = Readonly<Record<string, string | undefined>>;

async function on_path(program: string, environment: Environment): Promise<boolean> {
  for (const folder of (environment.PATH ?? '').split(delimiter).filter(Boolean))
    if (
      await access(join(folder, program), constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return true;
  return false;
}
/** Some systems have bubblewrap and stop it until a person changes a setting. */
function bubblewrap_starts(
  children: OwnedOneShotChildren,
  environment: Environment,
): Promise<boolean> {
  return new Promise((resolve) => {
    const child = children.spawn(
      'bwrap',
      ['--ro-bind', '/', '/', '--unshare-net', '--unshare-pid', '--proc', '/proc', 'true'],
      { env: { PATH: environment.PATH }, stdio: 'ignore', timeout: TRIAL_MS },
    );
    child.once('error', () => resolve(false));
    child.once('close', (code) => resolve(code === 0));
  });
}
/** Null: the sandbox of Claude Code can start on this computer. */
export async function missing_sandbox_tools(
  children: OwnedOneShotChildren,
  environment: Environment,
  platform: NodeJS.Platform = process.platform,
): Promise<MissingSandboxTools | null> {
  if (platform !== 'linux') return null;
  const names: string[] = [];
  for (const { program, name } of TOOLS)
    if (!(await on_path(program, environment))) names.push(name);
  if (names.length === 0)
    return (await bubblewrap_starts(children, environment))
      ? null
      : { names: [], install_command: null };
  for (const { program, command } of INSTALLERS)
    if (await on_path(program, environment))
      return { names, install_command: `${command} ${names.join(' ')}` };
  return { names, install_command: null };
}

/** Claude Code matches each command from its start, and only if it stands alone. */
const LEGACY_CLI = ALLOWED_STAFF_COMMANDS.map((command) => `panels ${command}:*`);
const BOTH = ALLOWED_STAFF_COMMANDS.flatMap((command) => [
  `panels ${command}:*`,
  `staff ${command}:*`,
]);

/** Claude Code asks for its own settings by itself, and for its skills, agents and commands. */
const asks_by_itself = (name: string) => name === '.claude' || name === '.mcp.json';

/** A rule for the check of Claude Code, which decides in place of a person in the mode "auto". */
const only_the_user = (staff: boolean) =>
  'Only the User changes these settings of Regular Staff (also called Panels): the modes of the agent programs, Dangerous mode, its permission cards and its approvals. ' +
  `Never do this for the User, in any way. An agent talks to Regular Staff only with the \`${staff ? 'staff' : 'panels'}\` command.`;

/**
 * Without a sandbox, Claude Code asks before each command. With one, it must refuse to start if the
 * sandbox fails, because it runs the commands inside without a question.
 */
export const asks_first_settings = (
  has_sandbox: boolean,
  folder: string,
  staff = false,
): Pick<Settings, 'permissions' | 'sandbox' | 'autoMode'> => {
  const commands = staff ? BOTH : LEGACY_CLI;
  return {
    autoMode: { hard_deny: ['$defaults', only_the_user(staff)] },
    permissions: {
      allow: commands.map((command) => `Bash(${command})`),
      // Two slashes start an absolute path.
      deny: [`Edit(/${folder}/${OWNERSHIP_FILE})`],
      ask: PROGRAM_SETTINGS.filter((name) => !asks_by_itself(name)).flatMap((name) => [
        `Edit(/${folder}/${name})`,
        `Edit(/${folder}/${name}/**)`,
      ]),
    },
    sandbox: has_sandbox
      ? {
          enabled: true,
          failIfUnavailable: true,
          autoAllowBashIfSandboxed: true,
          excludedCommands: commands,
          filesystem: {
            denyWrite: READ_ONLY_NAMES.filter((name) => !asks_by_itself(name)).map((name) =>
              join(folder, name),
            ),
          },
        }
      : { enabled: false },
  };
};
/** All of them work inside the same sandbox, and our settings ask in each one. */
const ASKING_MODES = ['default', 'acceptEdits', 'auto'] as const;

export type ClaudeAccess =
  | { readonly asks_first: false }
  | {
      readonly asks_first: true;
      readonly mode?: string | undefined;
      readonly staff_command?: boolean;
      readonly has_sandbox: boolean;
    };

/** An unknown mode becomes the one that asks the most. */
export const access_mode = (access: ClaudeAccess): Options['permissionMode'] =>
  access.asks_first
    ? (ASKING_MODES.find((mode) => mode === access.mode) ?? 'default')
    : CLAUDE_PERMISSION_MODE;
/** For a running Claude Code. Null takes our value away again. */
export const access_settings = (access: ClaudeAccess, folder: string) =>
  access.asks_first
    ? asks_first_settings(access.has_sandbox, folder, access.staff_command)
    : { permissions: null, sandbox: { enabled: false }, autoMode: null };
