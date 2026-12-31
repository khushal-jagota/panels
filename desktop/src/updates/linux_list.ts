import { INSTALLED_NAMES } from '../installation_names';
import { UpdateFault } from './failures';
import { desktopRelease, installedAtLeast } from './logic';

export interface LinuxUpdate {
  version: string;
  sha512: string;
  minimumPackage?: string;
}

export function readLinuxUpdate(currentVersion: string, list: Buffer, releaseVersion?: string): LinuxUpdate | null {
  const fields = /^version: ([0-9.]+)\npath: ([a-zA-Z0-9._-]+)\nsha512: ([A-Za-z0-9+/]{86}==)\n(?:minimumPackage: ([0-9.]+)\n)?$/.exec(list.toString('utf8'));
  const version = fields?.[1];
  const minimumPackage = fields?.[4];
  const valid = (value: string) => desktopRelease('desktop-v' + value, false, false);
  if (!version || (releaseVersion !== undefined && version !== releaseVersion) || !valid(version) || !valid(currentVersion) || (minimumPackage && !valid(minimumPackage)) ||
      fields?.[2] !== INSTALLED_NAMES.linux_app_archive.newest || !fields[3])
    throw new UpdateFault('metadata', 'Invalid Linux update list.');
  if (installedAtLeast(currentVersion, version)) return null;
  return { version, sha512: fields[3], minimumPackage };
}

const LIST_LIMIT = 4096;

export async function linuxOffer(
  feed: string, currentVersion: string, packageVersion: string, request: typeof fetch, signal: AbortSignal, releaseVersion?: string,
) {
  const response = await request(new URL(INSTALLED_NAMES.linux_app_list.newest, feed), { cache: 'no-store', signal });
  if (!response.ok || !response.body) throw new UpdateFault('metadata', 'The Linux update list is unavailable.');
  const reader = response.body.getReader();
  const bytes = Buffer.alloc(LIST_LIMIT);
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > LIST_LIMIT) {
      await reader.cancel();
      throw new UpdateFault('metadata', 'The Linux update list is too large.');
    }
    bytes.set(value, size);
    size += value.length;
  }
  const update = readLinuxUpdate(currentVersion, bytes.subarray(0, size), releaseVersion);
  if (!update) return null;
  if (update.minimumPackage && !installedAtLeast(packageVersion, update.minimumPackage))
    return { kind: 'package' as const, version: update.version };
  return { kind: 'archive' as const, ...update, url: new URL(INSTALLED_NAMES.linux_app_archive.newest, feed) };
}
