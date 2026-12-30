import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { macho_arm64 } from '../machine/packaging/native_files.ts';

export const helperName = 'Regular Staff Messages Helper';
export const helperId = 'com.panels.messages-helper';
const source = fileURLToPath(new URL('.', import.meta.url));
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
  await run([
    '/usr/bin/clang',
    '-arch',
    'arm64',
    '-fobjc-arc',
    '-O2',
    join(source, 'helper.m'),
    '-framework',
    'AppKit',
    '-framework',
    'CoreServices',
    '-framework',
    'Contacts',
    '-framework',
    'JavaScriptCore',
    '-lsqlite3',
    '-o',
    program,
  ]);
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
