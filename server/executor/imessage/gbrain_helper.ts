/** Takes GBrain Helper away from a Mac. Regular Staff put it there before its own helper could read for the memory. */
import { existsSync } from 'node:fs';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import { run_command } from '../../memory/command.ts';

export const GBRAIN_HELPER = 'GBrain Helper.app';
const BUNDLE_ID = 'io.gbrain.apple-helper';

/** An app that the person got from somebody else, or uses for more than this home, stays. */
export async function remove_gbrain_helper(
  ours: string,
  home: string,
  children: OwnedOneShotChildren,
): Promise<void> {
  const app = join(home, 'Applications', GBRAIN_HELPER);
  const folder = join(home, 'Library/Application Support/GBrain Helper');
  if (!existsSync(app)) return;
  const run = (...argv: string[]) =>
    run_command(
      children,
      argv,
      { PATH: '/usr/bin:/bin', HOME: home },
      { limit_seconds: 30, signal: children.signal },
    );
  const team = async (bundle: string) => {
    const { err } = await run('/usr/bin/codesign', '--display', '--verbose=4', bundle);
    return /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(err)?.[1];
  };
  const signed_by = await team(ours);
  if (signed_by === undefined || signed_by !== (await team(app))) return;
  const config = join(folder, 'config.json');
  const { tokens } = existsSync(config)
    ? (JSON.parse(await readFile(config, 'utf8')) as { tokens: { name: string }[] })
    : { tokens: [] };
  // A home of a later version uses its new name there.
  if (tokens.some(({ name }) => !['panels', 'regular-staff'].includes(name))) return;
  await run(join(app, 'Contents/MacOS/gbrain-apple-helper'), 'unregister');
  // macOS finds the rights of an app by its name, and only while the app is there.
  await run('/usr/bin/tccutil', 'reset', 'All', BUNDLE_ID);
  await rm(folder, { recursive: true, force: true });
  await rm(app, { recursive: true, force: true });
}
