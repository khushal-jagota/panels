import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { INSTALLED_NAMES } from '../../installation/names.ts';
import { PINNED, folder_sha256, read_gbrain_source } from '../../memory/release_files.ts';
import { macho_arm64 } from '../machine/packaging/native_files.ts';

export const helperName = 'Regular Staff Messages Helper';
export const helperId = INSTALLED_NAMES.mac_messages_helper_identifier.newest;
const source = fileURLToPath(new URL('.', import.meta.url));
const target = 'arm64-apple-macos13.0';

/** The code with which GBrain Helper reads messages and contacts, unchanged, from GBrain's own source. */
async function helper_core(folder: string, run: (args: string[]) => Promise<unknown>) {
  const archive = join(folder, 'gbrain.tar.gz');
  await writeFile(archive, await read_gbrain_source(AbortSignal.timeout(120_000)));
  await run(['/usr/bin/tar', '-xzf', archive, '-C', folder, '--strip-components', '1']);
  const sources = join(folder, 'apple/helper/Sources/HelperCore');
  const sha256 = folder_sha256(sources);
  if (sha256 !== PINNED.gbrain.helper_core)
    throw new Error(`HelperCore of GBrain has another checksum: ${sha256}`);
  return {
    files: (await readdir(sources)).map((name) => join(sources, name)),
    license: join(folder, 'LICENSE'),
  };
}
export async function build_messages_helper(
  folder: string,
  identity: string,
  run: (args: string[]) => Promise<unknown>,
  trial = false,
) {
  const name = trial ? 'Messages Trial Helper' : helperName;
  const app = join(folder, name + '.app');
  const resources = join(app, 'Contents/Resources');
  const program = join(app, 'Contents/MacOS/MessagesHelper');
  await mkdir(folder, { recursive: true });
  await mkdir(app);
  await mkdir(dirname(program), { recursive: true });
  await mkdir(resources, { recursive: true });
  const info = await readFile(join(source, 'Info.plist'), 'utf8');
  await writeFile(
    join(app, 'Contents/Info.plist'),
    trial ? info.replace(helperName, name).replace(helperId, helperId + '.trial') : info,
  );
  for (const file of ['messages.js', 'send.applescript'])
    await cp(join(source, file), join(resources, file));
  const work = await mkdtemp(join(folder, '.helper-core-'));
  try {
    const core = await helper_core(work, run);
    await cp(core.license, join(resources, 'GBrain-LICENSE'));
    const object = join(work, 'helper.o');
    await run([
      ...['/usr/bin/clang', '-target', target, '-fobjc-arc', '-O2'],
      ...['-c', join(source, 'helper.m'), '-o', object],
    ]);
    await run([
      ...['/usr/bin/xcrun', 'swiftc', '-target', target, '-swift-version', '5', '-O'],
      ...['-whole-module-optimization', '-parse-as-library', '-module-name', 'MessagesHelper'],
      ...[...core.files, join(source, 'memory.swift'), object],
      ...['AppKit', 'CoreServices', 'Contacts', 'JavaScriptCore'].flatMap((name) => [
        '-framework',
        name,
      ]),
      ...['-lsqlite3', '-o', program],
    ]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  await macho_arm64(program, true);
  await run([
    '/usr/bin/codesign',
    '--force',
    '--sign',
    identity,
    '--options',
    'runtime',
    ...(identity === '-' ? [] : ['--timestamp']),
    '--entitlements',
    join(source, 'entitlements.plist'),
    app,
  ]);
  await run(['/usr/bin/codesign', '--verify', '--strict', app]);
  return app;
}
