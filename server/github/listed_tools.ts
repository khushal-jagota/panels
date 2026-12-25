import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getConnectorAssetDirectory } from '@oomol-lab/open-connector';
import { PROGRAM_TOOLS } from './logic/tools.ts';
import type { GitHubTool } from './logic/tools.ts';

let listed: ReadonlyMap<string, GitHubTool> | undefined;
/** One tool of GitHub, read from the list that ships with the connector, so this starts nothing. */
export function github_tool(name: string): GitHubTool {
  if (!listed) {
    const file = join(getConnectorAssetDirectory(), 'catalog', 'apps', 'github.json');
    const { actions } = JSON.parse(readFileSync(file, 'utf8')) as {
      actions: Array<{ name: string; description: string; operationType: string }>;
    };
    listed = new Map(
      [
        ...actions.map(({ name: tool, description, operationType }): GitHubTool => ({
          tool,
          description,
          effect:
            operationType === 'read' ? 'read' : operationType === 'write' ? 'change' : 'delete',
        })),
        ...Object.values(PROGRAM_TOOLS),
      ].map((tool) => [tool.tool, tool]),
    );
  }
  return listed.get(name) ?? PROGRAM_TOOLS.other;
}
