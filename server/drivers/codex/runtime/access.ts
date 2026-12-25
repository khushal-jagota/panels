import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ALLOWED_PANELS_COMMANDS } from '../../../agent_access/allowed_commands.ts';
import { PROGRAM_SETTINGS } from '../../../agent_access/program_settings.ts';
import { BackendSpawnFailed } from '../../../conversation/backends/contracts.ts';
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
  const settings = PROGRAM_SETTINGS.map((name) => `${JSON.stringify(name)}="read"`).join(',');
  return [
    '-c',
    `permissions={${PROFILE}={extends=":workspace",filesystem={":workspace_roots"={"."="write",${settings}},":slash_tmp"="read"},network={enabled=false}}}`,
    // Codex does not start with a profile unless one is the default.
    '-c',
    'default_permissions=":workspace"',
  ];
};
const ASKS = { approvalPolicy: 'on-request', approvalsReviewer: 'user' } as const;
const FULL = { approvalPolicy: 'never', approvalsReviewer: 'user' } as const;
export const thread_access = (asks_first: boolean): ThreadAccess =>
  asks_first ? { ...ASKS, permissions: PROFILE } : { ...FULL, sandbox: 'danger-full-access' };
export const turn_access = (asks_first: boolean): TurnAccess =>
  asks_first
    ? { ...ASKS, permissions: PROFILE }
    : { ...FULL, sandboxPolicy: { type: 'dangerFullAccess' } };
export const CANNOT_ASK_FIRST = 'This version of Codex cannot ask first. Update Codex.';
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

const allowed_command_rules = (): string =>
  '# Regular Staff writes this file at each start.\n' +
  ALLOWED_PANELS_COMMANDS.map(
    (command) =>
      `prefix_rule(pattern=${JSON.stringify(['panels', ...command.split(' ')])}, decision="allow")\n`,
  ).join('');
/** The sandbox of Codex keeps `.codex` read-only for the agent. */
export async function write_allowed_command_rules(workspace_folder: string): Promise<void> {
  let folder = await realpath(workspace_folder);
  for (const name of ['.codex', 'rules']) {
    folder = join(folder, name);
    await mkdir(folder, { recursive: true });
    if ((await realpath(folder)) !== folder)
      throw new BackendSpawnFailed(
        `Codex cannot ask first here, because ${folder} is a link to another folder. Remove the link.`,
      );
  }
  // A new file takes the place of a link with this name.
  const file = join(folder, 'panels.rules');
  const next = `${file}.${randomUUID()}`;
  await writeFile(next, allowed_command_rules(), { flag: 'wx' });
  await rename(next, file);
}
