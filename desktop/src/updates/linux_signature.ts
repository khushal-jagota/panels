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
  keys: readonly string[], currentVersion: string, list: Buffer, signature: Buffer | undefined,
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
  if (!version || !valid(version) || !valid(currentVersion) || (minimumPackage && !valid(minimumPackage)) ||
      fields?.[2] !== INSTALLED_NAMES.linux_app_archive.newest || !fields[3])
    throw new UpdateFault('metadata', 'Invalid Linux update list.');
  if (installedAtLeast(currentVersion, version)) return null;
  return { version, sha512: fields[3], minimumPackage };
}

export async function linuxOffer(
  feed: string, currentVersion: string, packageVersion: string, request: typeof fetch, signal: AbortSignal,
) {
  const keys: readonly string[] = require('./linux_public_keys.json');
  if (keys.length === 0) return null;
  const read = async (name: string) => {
    const response = await request(new URL(name, feed), { cache: 'no-store', signal });
    if (!response.ok) throw new UpdateFault('metadata', 'The signed Linux update list is unavailable.');
    return Buffer.from(await response.arrayBuffer());
  };
  const [list, signature] = await Promise.all([
    read(INSTALLED_NAMES.linux_app_list.newest), read(INSTALLED_NAMES.linux_app_list_signature.newest),
  ]);
  const update = verifyLinuxUpdate(keys, currentVersion, list, signature);
  if (!update) return null;
  if (update.minimumPackage && !installedAtLeast(packageVersion, update.minimumPackage))
    return { kind: 'package' as const, version: update.version };
  return { kind: 'archive' as const, ...update, url: new URL(INSTALLED_NAMES.linux_app_archive.newest, feed) };
}
