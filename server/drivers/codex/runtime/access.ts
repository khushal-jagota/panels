import type { ShellCommands } from '../../core/executor.ts';
import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ALLOWED_PANELS_COMMANDS } from '../../../agent_access/allowed_commands.ts';
import { READ_ONLY_NAMES } from '../../../agent_access/program_settings.ts';
import { BackendSpawnFailed } from '../../../conversation/backends/contracts.ts';
import type { ResolvedConversationStart } from '../../../conversation/contracts.ts';
import { CODEX_APPROVES_FOR_ME } from '../manifest.ts';
import type { ThreadStartParams, TurnStartParams } from './protocol.ts';

type ThreadAccess = Pick<
  ThreadStartParams,
  'approvalPolicy' | 'approvalsReviewer' | 'sandbox' | 'permissions'
>;
type TurnAccess = Pick<
  TurnStartParams,
  'approvalPolicy' | 'approvalsReviewer' | 'sandboxPolicy' | 'permissions'
>;

const PROFILE = 'asks_first';
/** The folder and the temporary folder are writable, and the internet is closed. */
export const profile_arguments = (): string[] => {
  const settings = READ_ONLY_NAMES.map((name) => `${JSON.stringify(name)}="read"`).join(',');
  return [
    '-c',
    `permissions={${PROFILE}={extends=":workspace",filesystem={":workspace_roots"={"."="write",${settings}},":slash_tmp"="read"},network={enabled=false}}}`,
    // Codex does not start with a profile unless one is the default.
    '-c',
    'default_permissions=":workspace"',
  ];
};
/** The reviewer of Codex decides in place of a person, inside the same profile. */
const asks = (mode: string | undefined) =>
  ({
    approvalPolicy: 'on-request',
    approvalsReviewer: mode === CODEX_APPROVES_FOR_ME ? 'auto_review' : 'user',
  }) as const;
const FULL = { approvalPolicy: 'never', approvalsReviewer: 'user' } as const;
type StartedAccess = Pick<ResolvedConversationStart, 'asks_first' | 'mode'>;
export const thread_access = ({ asks_first, mode }: StartedAccess): ThreadAccess =>
  asks_first ? { ...asks(mode), permissions: PROFILE } : { ...FULL, sandbox: 'danger-full-access' };
export const turn_access = ({ asks_first, mode }: StartedAccess): TurnAccess =>
  asks_first
    ? { ...asks(mode), permissions: PROFILE }
    : { ...FULL, sandboxPolicy: { type: 'dangerFullAccess' } };
export const CANNOT_ASK_FIRST =
  'This version of Codex cannot work in a mode that asks. Update Codex.';
/** An older Codex leaves out what it does not know, and starts with the person's own access. */
export function require_profile(active: string | null): void {
  if (active !== PROFILE) throw new BackendSpawnFailed(CANNOT_ASK_FIRST);
}

/**
 * Codex writes a folder that it does not trust yet into the config.toml of the person, unless its
 * start names the folder. It reads this table form only, not a dotted key.
 */
export const trusted_folder_arguments = (folder: string): string[] => [
  '-c',
  `projects={${JSON.stringify(folder)}={trust_level="trusted"}}`,
];

function allowed_command_rules(commands: ShellCommands): string {
  const names: string[] = [];
  if (commands.panels_command) names.push('panels');
  if (commands.staff_command) names.push('staff');
  return (
    '# Regular Staff writes this file at each start.\n' +
    ALLOWED_PANELS_COMMANDS.flatMap((command) =>
      names.map(
        (name) =>
          `prefix_rule(pattern=${JSON.stringify([name, ...command.split(' ')])}, decision="allow")\n`,
      ),
    ).join('')
  );
}
/** The sandbox of Codex keeps `.codex` read-only for the agent. */
export async function write_allowed_command_rules(
  workspace_folder: string,
  commands: ShellCommands = { staff_command: false, panels_command: true },
): Promise<void> {
  let folder = await realpath(workspace_folder);
  for (const name of ['.codex', 'rules']) {
    folder = join(folder, name);
    await mkdir(folder, { recursive: true });
    if ((await realpath(folder)) !== folder)
      throw new BackendSpawnFailed(
        `Codex cannot work in a mode that asks here, because ${folder} is a link to another folder. Remove the link.`,
      );
  }
  // A new file takes the place of a link with this name.
  const file = join(folder, 'panels.rules');
  const next = `${file}.${randomUUID()}`;
  await writeFile(next, allowed_command_rules(commands), { flag: 'wx' });
  await rename(next, file);
}
