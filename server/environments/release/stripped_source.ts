import { readFile, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { join, posix } from 'node:path';

export const COMMAND_ENTRYPOINT = 'server/cli/main.ts';
export const STRIPPED_SOURCE_LOADER = 'server/cli/stripped_source.cjs';
/** These run a server or a whole environment, so their start time does not count. */
const NOT_STRIPPED: ReadonlySet<string> = new Set([
  'server/cli/operator_commands.ts',
  'server/executor/machine/cli.ts',
]);
const LOCAL_IMPORT = /\b(?:from|import)\s*\(?\s*['"](\.[^'"]+\.ts)['"]/g;

/**
 * Node strips the types of each file at each start, and that is most of the time of a short
 * command. A file that this pack lacks still runs, because Node then strips it as before.
 */
export async function write_stripped_source(root: string): Promise<void> {
  const sources = new Map<string, string>();
  const paths = [COMMAND_ENTRYPOINT];
  for (let path = paths.pop(); path !== undefined; path = paths.pop()) {
    if (sources.has(path) || NOT_STRIPPED.has(path)) continue;
    const source = stripTypeScriptTypes(await readFile(join(root, path), 'utf8'));
    sources.set(path, source);
    for (const [, specifier] of source.matchAll(LOCAL_IMPORT))
      paths.push(posix.join(posix.dirname(path), specifier!));
  }
  const sorted = [...sources].sort(([a], [b]) => (a < b ? -1 : 1));
  await writeFile(
    join(root, STRIPPED_SOURCE_LOADER.replace(/\.cjs$/, '.json')),
    JSON.stringify(Object.fromEntries(sorted)),
  );
}
