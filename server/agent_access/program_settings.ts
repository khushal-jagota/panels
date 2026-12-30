import { lstat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { OWNERSHIP_FILE } from '../ticket_workspaces/contracts.ts';

export const OPENCODE_SETTINGS = ['opencode.json', 'opencode.jsonc'] as const;

/**
 * The settings of agent programs in the folder where they start. An agent that asks first needs a
 * yes to change one, also of another program, because a review can start another program there.
 */
export const PROGRAM_SETTINGS: readonly string[] = [
  '.agents',
  '.claude',
  '.cline',
  '.clinerules',
  '.codex',
  '.factory',
  '.fx',
  '.gemini',
  '.github',
  '.grok',
  '.hermes',
  '.kilo',
  '.kilocode',
  '.kimi',
  '.letta',
  '.maki',
  '.mastracode',
  '.mcp.json',
  '.muse',
  '.omp',
  '.opencode',
  '.pi',
  '.qoder',
  '.vibe',
  '.vscode',
  'kilo.json',
  'kilo.jsonc',
  ...OPENCODE_SETTINGS,
];

/** What an agent that asks first reads and does not write in its folder. */
export const READ_ONLY_NAMES: readonly string[] = [...PROGRAM_SETTINGS, OWNERSHIP_FILE];

/**
 * While a command runs, a sandbox puts an empty read-only file in place of each name that is not
 * there. Codex leaves these files behind when it stops in the middle of a command.
 */
export async function remove_sandbox_placeholders(folder: string): Promise<void> {
  await Promise.all(
    READ_ONLY_NAMES.map(async (name) => {
      const path = join(folder, name);
      try {
        const file = await lstat(path);
        if (file.isFile() && file.size === 0 && (file.mode & 0o222) === 0) await unlink(path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }),
  );
}
