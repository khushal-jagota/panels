import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

const folder = join(import.meta.dirname, '../../../.github/workflows');
const source = (name: string) => readFileSync(join(folder, name), 'utf8');

/** True if the workflow, or a workflow that it calls, has a job on a GitHub Mac. */
function takes_a_mac(name: string): boolean {
  const text = source(name);
  if (/macos-\d/.test(text)) return true;
  return [...text.matchAll(/uses: \.\/\.github\/workflows\/(\S+)/g)].some((call) =>
    takes_a_mac(call[1]!),
  );
}

// GitHub has few free Macs, and a release waits for the same ones.
test('a merge into staging takes a GitHub Mac only for the files of the Mac app', () => {
  const other_paths = readdirSync(folder)
    .filter(takes_a_mac)
    .flatMap((name) => {
      const push = parse(source(name)).on?.push;
      if (!push?.branches?.includes('staging')) return [];
      return ((push.paths ?? ['**']) as string[])
        .filter((path) => !path.startsWith('desktop/') && !path.startsWith('.github/workflows/'))
        .map((path) => `${name}: ${path}`);
    });
  expect(other_paths).toEqual([]);
});
