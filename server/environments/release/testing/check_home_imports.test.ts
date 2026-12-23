import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'vitest';
import { BUILT_IN_MANIFESTS } from '../../../drivers/built_in_manifests.ts';
import { packaged_server_source } from '../../../executor/machine/packaging/build.ts';
import { MAC_STATIC_FILES } from '../../../executor/machine/packaging/configuration.ts';
import { executable_imports, home_executable_imports } from './check_home_imports.ts';

test('the home and executor only import sources their packages ship', () => {
  const root = resolve(import.meta.dirname, '../../../..');
  const reached = home_executable_imports(root);
  assert.deepEqual(
    [...reached].filter((file) => file.startsWith('web/')),
    [],
  );

  const files = executable_imports(root, ['server/executor/machine/cli.ts']);
  const pruned = BUILT_IN_MANIFESTS.flatMap(({ manifest }) => manifest.install?.pruned_paths ?? []);
  const missing_executor = [...files].filter(
    (path) =>
      path.startsWith('web/') ||
      pruned.some((name) => path === name || path.startsWith(name + '/')) ||
      (!MAC_STATIC_FILES.includes(path) &&
        !(path.startsWith('server/') && packaged_server_source(path.slice('server/'.length)))),
  );
  assert.deepEqual(missing_executor, []);
});
