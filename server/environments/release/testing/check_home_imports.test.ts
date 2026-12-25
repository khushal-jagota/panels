import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'vitest';
import { BUILT_IN_MANIFESTS } from '../../../drivers/built_in_manifests.ts';
import { unused_in_packages } from '../configuration.ts';
import { executable_imports, home_executable_imports } from './check_home_imports.ts';

test('the home and the machine code import no file that the packages leave out', () => {
  const root = resolve(import.meta.dirname, '../../../..');
  const pruned = BUILT_IN_MANIFESTS.flatMap(({ manifest }) => manifest.install?.pruned_paths ?? []);
  const reached = [
    ...home_executable_imports(root),
    ...executable_imports(root, ['server/executor/machine/cli.ts']),
  ];
  assert.deepEqual(
    reached.filter(
      (path) =>
        unused_in_packages(path) ||
        pruned.some((name) => path === name || path.startsWith(name + '/')),
    ),
    [],
  );
});
