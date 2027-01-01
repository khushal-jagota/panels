import { STAFF_LAUNCHER } from '../../../installation/commands.ts';
import {
  chmod,
  cp,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { create as create_tar } from 'tar';
import { hash_archive, write_hardlinks_as_files } from '../../../environments/release/archive.ts';
import { digest_machine_build } from '../../../environments/release/machine_identity.ts';
import { ARCHIVE_GZIP_LEVEL } from '../../../environments/release/configuration.ts';
import {
  checked_source,
  check_packaged_node,
  export_app,
} from '../../../environments/release/build.ts';
import type { ReleaseExecution } from '../../../environments/release/contracts.ts';
import { path_is_within } from '../../../core/path_containment.ts';
import {
  mac_launcher_program,
  MAC_RUNTIME_MESSAGES_HELPER,
} from '../../../installation/service_definition.ts';
import { mac_launcher_bundle, MAC_APP_NAME, MAC_RUNTIME_LAUNCHER_APP } from '../platform.ts';
import {
  MAC_RUNTIME_ARCHIVE_NAME,
  MAX_MAC_RUNTIME_ARCHIVE_BYTES,
  MAX_MAC_RUNTIME_EXPANDED_BYTES,
} from '../configuration.ts';
import { macho_arm64, node_version, paths } from './native_files.ts';
import { MAC_RUNTIME_CONSOLE } from './configuration.ts';

export interface MacPackageOptions {
  readonly source_root: string;
  readonly node_distribution: string;
  readonly output: string;
  readonly revision: string;
  readonly launcher_app: string;
}
/**
 * The launcher app is checked for shape here, and its signature is checked only where code may
 * run.
 */
async function mac_launcher_app(app: string): Promise<void> {
  if (basename(app) !== MAC_APP_NAME || !(await lstat(app)).isDirectory())
    throw new Error('The launcher input must be a ' + MAC_APP_NAME + ' directory.');
  const info = await readFile(join(app, 'Contents/Info.plist'), 'utf8');
  if (!info.includes(`<string>${mac_launcher_bundle().bundle_id}</string>`))
    throw new Error('The launcher app has a different bundle identity.');
  await macho_arm64(mac_launcher_program(app), true);
  for (const path of await paths(app)) {
    const entry = await lstat(path);
    if (!entry.isFile() && !entry.isDirectory())
      throw new Error(`The launcher app contains an unsupported entry: ${path}`);
  }
}
export async function assemble_mac_runtime(
  options: MacPackageOptions,
  execution: ReleaseExecution,
) {
  const checked = await checked_source(options.source_root, options.revision, execution);
  if (!isAbsolute(options.output)) throw new Error('Package output must be absolute.');
  const output = join(await realpath(dirname(options.output)), basename(options.output));
  const inputs = await Promise.all(
    [checked.source, options.node_distribution, options.launcher_app].map((path) => realpath(path)),
  );
  if (inputs.some((root) => path_is_within(root, output)))
    throw new Error('Package output must be outside its inputs.');
  await mkdir(output, { mode: 0o700 });
  const runtime = join(output, 'runtime');
  await export_app(checked, runtime, true, execution);
  await chmod(runtime, 0o755);
  const built = await complete_mac_runtime(runtime, options);
  await check_packaged_node(runtime, execution);
  return { output, ...built };
}
/** Adds the files that only a Mac has to the files that every package has. */
export async function complete_mac_runtime(
  runtime: string,
  options: Pick<MacPackageOptions, 'node_distribution' | 'launcher_app' | 'revision'>,
) {
  const node = await realpath(options.node_distribution),
    launcher = await realpath(options.launcher_app);
  await macho_arm64(join(node, 'bin/node'), true);
  const version = await node_version(node);
  await mac_launcher_app(launcher);
  await mkdir(join(runtime, 'node/bin'), { recursive: true });
  await cp(join(node, 'bin/node'), join(runtime, 'node/bin/node'));
  await cp(join(node, 'LICENSE'), join(runtime, 'node/LICENSE'));
  const helper = join(dirname(launcher), basename(MAC_RUNTIME_MESSAGES_HELPER));
  for (const [app, place] of [
    [launcher, MAC_RUNTIME_LAUNCHER_APP],
    [helper, MAC_RUNTIME_MESSAGES_HELPER],
  ] as const)
    await cp(app, join(runtime, place), { recursive: true, verbatimSymlinks: true });
  await mkdir(join(runtime, 'bin'));
  await writeFile(join(runtime, 'bin/staff'), STAFF_LAUNCHER, { mode: 0o755 });
  await writeFile(join(runtime, 'bin/panels'), MAC_RUNTIME_CONSOLE, { mode: 0o755 });
  await writeFile(
    join(runtime, 'mac-runtime.json'),
    JSON.stringify({
      schema_version: 1,
      application_revision: options.revision,
      platform: 'darwin',
      architecture: 'arm64',
    }) + '\n',
  );
  const native_modules = (await paths(join(runtime, 'server/node_modules'))).filter((path) =>
    path.endsWith('.node'),
  );
  const sqlite = [
    'prebuilds/darwin-arm64.node',
    'build/Debug/better_sqlite3.node',
    'build/Release/better_sqlite3.node',
  ].map((name) => join(runtime, 'server/node_modules/better-sqlite3', name));
  const sqlite_binary = sqlite.find((path) => native_modules.includes(path));
  const koffi_binary = [
    '@koromix/koffi-darwin-arm64/darwin_arm64/koffi.node',
    'koffi/build/koffi/darwin_arm64/koffi.node',
  ]
    .map((name) => join(runtime, 'server/node_modules', name))
    .find((path) => native_modules.includes(path));
  if (!sqlite_binary || !koffi_binary)
    throw new Error('Darwin arm64 SQLite and Koffi addons are required.');
  await macho_arm64(sqlite_binary);
  await macho_arm64(koffi_binary);
  let expanded = 0;
  for (const path of await paths(runtime)) {
    if (relative(runtime, path).includes('\\'))
      throw new Error(`Unsupported runtime name: ${path}`);
    const info = await lstat(path);
    if (info.isSymbolicLink()) {
      if (isAbsolute(await readlink(path)) || !path_is_within(runtime, await realpath(path)))
        throw new Error(`Runtime link escapes the package: ${path}`);
    } else if (info.isFile()) expanded += info.size;
    else if (!info.isDirectory()) throw new Error(`Unsupported runtime entry: ${path}`);
    if (info.mode & 0o7000) throw new Error(`Runtime entry has special permission bits: ${path}`);
  }
  if (expanded > MAX_MAC_RUNTIME_EXPANDED_BYTES)
    throw new Error('Mac runtime exceeds its expanded size limit.');
  const build_id = await digest_machine_build(runtime);
  const marker = JSON.parse(await readFile(join(runtime, 'mac-runtime.json'), 'utf8'));
  await writeFile(
    join(runtime, 'mac-runtime.json'),
    JSON.stringify({ ...marker, build_id }) + '\n',
  );
  return { runtime, version, build_id };
}
export async function build_mac_package(options: MacPackageOptions, execution: ReleaseExecution) {
  const { output, ...completed } = await assemble_mac_runtime(options, execution);
  return archive_mac_runtime(output, options.revision, completed);
}
export async function archive_mac_runtime(
  output: string,
  revision: string,
  { runtime, version, build_id }: Awaited<ReturnType<typeof complete_mac_runtime>>,
) {
  const archive = join(output, MAC_RUNTIME_ARCHIVE_NAME);
  await create_tar(
    {
      cwd: runtime,
      file: archive,
      gzip: { level: ARCHIVE_GZIP_LEVEL },
      portable: true,
      onWriteEntry: write_hardlinks_as_files,
    },
    (await readdir(runtime)).sort(),
  );
  if ((await stat(archive)).size > MAX_MAC_RUNTIME_ARCHIVE_BYTES)
    throw new Error('Mac runtime exceeds its archive size limit.');
  const result = {
    application_revision: revision,
    build_id,
    launcher_sha256: await digest_machine_build(join(runtime, MAC_RUNTIME_LAUNCHER_APP)),
    node_version: version,
    node_sha256: await hash_archive(join(runtime, 'node/bin/node')),
    archive_sha256: await hash_archive(archive),
  };
  await writeFile(join(output, 'build.json'), JSON.stringify(result, null, 2) + '\n');
  return result;
}
