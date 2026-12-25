/** What an install of one npm package can say about itself: its bytes on the disk, and all of them. */
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setInterval } from 'node:timers/promises';
import { is_record } from '../../core/records.ts';
import { download_text } from './checked_download.ts';
import type { InstallProgress } from './contracts.ts';

const REGISTRY = 'https://registry.npmjs.org';
const LOOK_MS = 2_000;
const STANDS_STILL_MS = 10_000;

/** The size that the vendor published for the package and its program for this machine, or null. */
async function published_bytes(name: string, signal: AbortSignal): Promise<number | null> {
  const read = async (path: string) => {
    const value: unknown = JSON.parse(await download_text(`${REGISTRY}/${path}`, signal));
    return is_record(value) ? value : {};
  };
  const size = (value: Record<string, unknown>) =>
    is_record(value.dist) && Number.isSafeInteger(value.dist.unpackedSize)
      ? (value.dist.unpackedSize as number)
      : null;
  const main = await read(`${name}/latest`);
  // Other packages would add bytes that nobody counted.
  if (is_record(main.dependencies) && Object.keys(main.dependencies).length > 0) return null;
  const optional = is_record(main.optionalDependencies) ? main.optionalDependencies : {};
  const program = `-${process.platform}-${process.arch}`;
  const found = Object.entries(optional).find(([key]) => key.endsWith(program));
  if (found === undefined) return null;
  const [key, version] = found;
  // Codex publishes its programs as versions of one package: `npm:@openai/codex@1.2.3-linux-x64`.
  const alias = /^npm:(.+)@([^@]+)$/.exec(String(version));
  const own = size(main);
  const its = size(await read(`${alias?.[1] ?? key}/${alias?.[2] ?? String(version)}`));
  return own === null || its === null ? null : own + its;
}
async function bytes_in(folder: string, seen = new Set<number>()): Promise<number> {
  let bytes = 0;
  // npm moves and removes files meanwhile.
  for (const entry of await readdir(folder, { withFileTypes: true }).catch(() => [])) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) bytes += await bytes_in(path, seen);
    else {
      const file = await lstat(path).catch(() => null);
      // Claude gives its program a second name, which takes no more space.
      if (file === null || seen.has(file.ino)) continue;
      seen.add(file.ino);
      bytes += file.size;
    }
  }
  return bytes;
}
/** Keeps a number only while it is believable: it grows, and it stays within the whole. */
export function believable_progress(total_bytes: number) {
  let last = 0;
  let grew_at = 0;
  return (installed_bytes: number, now_ms: number): InstallProgress | undefined => {
    if (installed_bytes > last) grew_at = now_ms;
    last = installed_bytes;
    return installed_bytes > 0 &&
      installed_bytes <= total_bytes &&
      now_ms - grew_at < STANDS_STILL_MS
      ? { installed_bytes, total_bytes }
      : undefined;
  };
}
/** Tells how the install goes until `signal` ends it. A size that nobody can read ends it too. */
export async function follow_install(
  name: string,
  folder: string,
  tell: (progress: InstallProgress | undefined) => void,
  signal: AbortSignal,
): Promise<void> {
  try {
    const total = await published_bytes(name, signal);
    if (total === null) return;
    const believable = believable_progress(total);
    for await (const _ of setInterval(LOOK_MS, undefined, { signal }))
      tell(believable(await bytes_in(folder), performance.now()));
  } catch {
    // The install goes on without a number.
  } finally {
    tell(undefined);
  }
}
