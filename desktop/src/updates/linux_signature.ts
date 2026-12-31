import { createPublicKey, verify } from 'node:crypto';
import { INSTALLED_NAMES } from '../installation_names';
import { UpdateFault } from './failures';
import { desktopRelease, installedAtLeast } from './logic';

export interface LinuxUpdate {
  version: string;
  sha512: string;
  minimumPackage?: string;
}

export function verifyLinuxUpdate(
  keys: readonly string[], currentVersion: string, list: Buffer, signature: Buffer | undefined, expectedVersion?: string,
): LinuxUpdate | null {
  const invalid = new UpdateFault('verify', 'The Linux update signature is missing or invalid.');
  if (keys.length !== 2 || keys[0] === keys[1] || signature?.length !== 64) throw invalid;
  try {
    const trusted = keys.map(value => {
      const key = createPublicKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'spki' });
      if (key.asymmetricKeyType !== 'ed25519' || key.export({ format: 'der', type: 'spki' }).toString('base64') !== value)
        throw invalid;
      return key;
    });
    if (!trusted.some(key => verify(null, list, key, signature))) throw invalid;
  } catch {
    throw invalid;
  }

  const fields = /^version: ([0-9.]+)\npath: ([a-zA-Z0-9._-]+)\nsha512: ([A-Za-z0-9+/]{86}==)\n(?:minimumPackage: ([0-9.]+)\n)?$/.exec(list.toString('utf8'));
  const version = fields?.[1];
  const minimumPackage = fields?.[4];
  const valid = (value: string) => desktopRelease('desktop-v' + value, false, false);
  if (!version || (expectedVersion !== undefined && version !== expectedVersion) || !valid(version) || !valid(currentVersion) || (minimumPackage && !valid(minimumPackage)) ||
      fields?.[2] !== INSTALLED_NAMES.linux_app_archive.newest || !fields[3])
    throw new UpdateFault('metadata', 'Invalid Linux update list.');
  if (installedAtLeast(currentVersion, version)) return null;
  return { version, sha512: fields[3], minimumPackage };
}

export async function linuxOffer(
  feed: string, currentVersion: string, packageVersion: string, request: typeof fetch, signal: AbortSignal, expectedVersion?: string,
) {
  const keys: readonly string[] = require('./linux_public_keys.json');
  if (keys.length === 0) return null;
  const read = async (name: string, limit: number) => {
    const response = await request(new URL(name, feed), { cache: 'no-store', signal });
    if (!response.ok || !response.body) throw new UpdateFault('metadata', 'The signed Linux update list is unavailable.');
    const reader = response.body.getReader();
    const bytes = Buffer.alloc(limit);
    let offset = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return bytes.subarray(0, offset);
      if (offset + value.length > limit) {
        await reader.cancel();
        throw new UpdateFault('metadata', 'The Linux update list or signature is too large.');
      }
      bytes.set(value, offset);
      offset += value.length;
    }
  };
  const [list, signature] = await Promise.all([
    read(INSTALLED_NAMES.linux_app_list.newest, 4096), read(INSTALLED_NAMES.linux_app_list_signature.newest, 64),
  ]);
  const update = verifyLinuxUpdate(keys, currentVersion, list, signature, expectedVersion);
  if (!update) return null;
  if (update.minimumPackage && !installedAtLeast(packageVersion, update.minimumPackage))
    return { kind: 'package' as const, version: update.version };
  return { kind: 'archive' as const, ...update, url: new URL(INSTALLED_NAMES.linux_app_archive.newest, feed) };
}
