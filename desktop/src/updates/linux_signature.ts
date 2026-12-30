import { createHash, createPublicKey, verify } from 'node:crypto';
import { desktopRelease, newestDesktopRelease } from './logic';

export function verifyLinuxUpdate(
  keys: readonly string[], currentVersion: string, expectedArchive: string,
  list: Buffer, signature: Buffer | undefined, archive: Buffer,
): boolean {
  if (keys.length !== 2 || keys[0] === keys[1] || signature?.length !== 64) return false;
  try {
    const trusted = keys.map(value => {
      const key = createPublicKey({ key: Buffer.from(value, 'base64'), format: 'der', type: 'spki' });
      if (key.asymmetricKeyType !== 'ed25519' || key.export({ format: 'der', type: 'spki' }).toString('base64') !== value)
        throw new Error('Invalid Linux update key');
      return key;
    });
    if (!trusted.some(key => verify(null, list, key, signature))) return false;
  } catch {
    return false;
  }

  const fields = /^version: ([0-9.]+)\npath: ([a-zA-Z0-9_-][a-zA-Z0-9._-]*\.tar\.gz)\nsha512: ([A-Za-z0-9+/]{86}==)\n$/.exec(list.toString('utf8'));
  if (!fields || fields[2] !== expectedArchive) return false;
  const installed = desktopRelease('desktop-v' + currentVersion, false, false);
  const offered = desktopRelease('desktop-v' + fields[1], false, false);
  if (!installed || !offered || newestDesktopRelease([installed, offered]) !== offered) return false;
  return createHash('sha512').update(archive).digest('base64') === fields[3];
}
