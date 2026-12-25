import { randomUUID } from 'node:crypto';
import { mkdir, realpath, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ALLOWED_PANELS_COMMANDS } from '../../../agent_access/allowed_commands.ts';
import { BackendSpawnFailed } from '../../../conversation/backends/contracts.ts';
import type { ThreadStartParams, TurnStartParams } from './protocol.ts';

type ThreadAccess = Pick<ThreadStartParams, 'approvalPolicy' | 'approvalsReviewer' | 'sandbox'>;
type TurnAccess = Pick<TurnStartParams, 'approvalPolicy' | 'approvalsReviewer' | 'sandboxPolicy'>;

export const thread_access = (asks_first: boolean): ThreadAccess =>
  asks_first
    ? { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write' }
    : { approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access' };
export const turn_access = (asks_first: boolean): TurnAccess =>
  asks_first
    ? {
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandboxPolicy: {
          type: 'workspaceWrite',
          writableRoots: [],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: true,
        },
      }
    : {
        approvalPolicy: 'never',
        approvalsReviewer: 'user',
        sandboxPolicy: { type: 'dangerFullAccess' },
      };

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
