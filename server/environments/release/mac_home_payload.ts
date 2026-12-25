import { cp, mkdir, readFile, readdir } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { MAC_STATIC_FILES } from '../../executor/machine/packaging/configuration.ts';
import { is_record } from '../../core/records.ts';
import { BUILT_IN_MANIFESTS } from '../../drivers/built_in_manifests.ts';
import { PRODUCTION_PACKAGE_EXCLUDED_PATHS } from './configuration.ts';
import type { ReleaseExecution } from './contracts.ts';
import type { MacHomePayloadOptions } from './mac_home_contracts.ts';
import { require_generated_schema_frontier } from './migrations.ts';
import { assert_release_execution } from './process.ts';

async function production_packages(source: string, modules: string): Promise<void> {
  const declared: unknown = JSON.parse(await readFile(join(source, 'server/package.json'), 'utf8'));
  const installed: unknown = JSON.parse(
    await readFile(join(modules, '.package-lock.json'), 'utf8'),
  );
  if (
    !is_record(declared) ||
    !is_record(declared.dependencies) ||
    !is_record(installed) ||
    !is_record(installed.packages) ||
    Object.values(installed.packages).some((entry) => !is_record(entry) || entry.dev === true)
  )
    throw new Error('Provide production node_modules from npm ci --omit=dev');
  for (const [name, version] of Object.entries(declared.dependencies)) {
    const dependency: unknown = JSON.parse(
      await readFile(join(modules, name, 'package.json'), 'utf8'),
    );
    if (!is_record(dependency) || dependency.version !== version)
      throw new Error(`Production dependency differs from the source pin: ${name}`);
  }
}
export async function compose_mac_home_payload(
  options: MacHomePayloadOptions,
  execution: ReleaseExecution,
): Promise<void> {
  const {
    exported_source: exported,
    app,
    production_node_modules: modules,
    web_dist: web,
  } = options;
  await production_packages(exported, modules);
  const unused = new Set(
    [
      ...PRODUCTION_PACKAGE_EXCLUDED_PATHS,
      ...BUILT_IN_MANIFESTS.flatMap(({ manifest }) => manifest.install?.pruned_paths ?? []).map(
        (path) => relative('server/node_modules', path),
      ),
    ].map((path) => join(modules, path)),
  );
  const copy = async (from: string, to: string) => {
    assert_release_execution(execution);
    await mkdir(dirname(to), { recursive: true });
    await cp(from, to, {
      recursive: true,
      verbatimSymlinks: true,
      errorOnExist: true,
      force: false,
      // better-sqlite3 13.1.1 selects darwin-arm64 in its default loader, and its unused x64
      // prebuild cannot enter this arm64-only Mach-O closure.
      filter: (path) =>
        path !== join(modules, 'better-sqlite3/prebuilds/darwin-x64.node') && !unused.has(path),
    });
  };
  await mkdir(app, { mode: 0o700 });
  const server = join(exported, 'server');
  await cp(server, join(app, 'server'), {
    recursive: true,
    verbatimSymlinks: true,
    filter(path) {
      const name = relative(server, path),
        parts = name.split('/');
      return (
        !parts.some((part) => ['node_modules', 'testing', 'tests', '.git'].includes(part)) &&
        !name.endsWith('.test.ts') &&
        name !== 'test_host.ts'
      );
    },
  });
  await copy(modules, join(app, 'server/node_modules'));
  await copy(web, join(app, 'web/dist'));
  await copy(join(exported, 'assets'), join(app, 'assets'));
  for (const name of MAC_STATIC_FILES)
    if (!name.startsWith('server/')) await copy(join(exported, name), join(app, name));
  for (const name of await readdir(exported))
    if (/^(LICENSE|LICENCE|COPYING|NOTICE|COPYRIGHT)([._-].+)?$/i.test(name))
      await copy(join(exported, name), join(app, name));
  await require_generated_schema_frontier(app);
  assert_release_execution(execution);
}
