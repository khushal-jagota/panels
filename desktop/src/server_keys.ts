// Which key each server showed, so that a password goes only to the same server again.
// The Mac's own known_hosts is read, never written. The app keeps its own list beside it.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { ShownServerKey } from './server_setup_results';

export interface ServerKeys {
  /** Key types that this Mac knows for the server. Asking for them first avoids a false alarm. */
  readonly knownTypes: readonly string[];
  /** Whether the password can go to the server with this key. A first key is saved before the answer. */
  check(key: Buffer): 'trusted' | ShownServerKey;
}

/** The form that known_hosts uses for a server. */
export function serverKeyAddress(host: string, port: number): string {
  const name = host.toLowerCase();
  return port === 22 ? name : `[${name}]:${port}`;
}

export async function readServerKeys(
  address: string,
  files: { readonly own: string; readonly knownHosts?: string },
  accepted?: ShownServerKey,
): Promise<ServerKeys> {
  const own = readOwn(files.own);
  const saved = Object.hasOwn(own, address) ? own[address] : undefined;
  // The app's own entry wins: the person accepted a key that known_hosts can still contradict.
  const mac = await knownHostsKeys(address, files.knownHosts ?? join(homedir(), '.ssh/known_hosts'));
  let known: readonly string[] = saved === undefined ? mac.keys : [saved];
  return {
    knownTypes: known.map(keyType),
    check(key) {
      const text = key.toString('base64');
      const revoked = mac.revoked.includes(text);
      if (known.includes(text) && !revoked) return 'trusted';
      const digest = createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
      const shown = { address, fingerprint: `SHA256:${digest}` };
      const agreed = accepted?.address === address && accepted.fingerprint === shown.fingerprint;
      if (revoked || (known.length > 0 && !agreed)) return shown;
      mkdirSync(dirname(files.own), { recursive: true });
      writeFileSync(`${files.own}.next`, JSON.stringify({ ...readOwn(files.own), [address]: text }, null, 2), {
        mode: 0o600,
      });
      renameSync(`${files.own}.next`, files.own);
      known = [text];
      return 'trusted';
    },
  };
}

/** A list that cannot be read must stop the setup. An empty one would trust any server. */
function readOwn(path: string): Record<string, string> {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>) : {};
}

/** ssh-keygen reads every form of known_hosts: hashed names, patterns and ports. */
async function knownHostsKeys(
  address: string,
  path: string,
): Promise<{ readonly keys: readonly string[]; readonly revoked: readonly string[] }> {
  if (!existsSync(path)) return { keys: [], revoked: [] };
  const { stdout } = await promisify(execFile)('/usr/bin/ssh-keygen', ['-F', address, '-f', path], {
    timeout: 10_000,
  }).catch((error: { code?: unknown; stderr?: string }) => {
    // Exit code 1 without a message means that the file does not name this server.
    if (error.code === 1 && !error.stderr) return { stdout: '' };
    throw error;
  });
  const lines = stdout.split('\n').map((line) => line.split(/\s+/));
  return {
    // A line that starts with a marker has one more field. An authority's line names no server key.
    keys: lines.filter(([first]) => first && !/^[#@]/.test(first)).map((fields) => fields[2] ?? ''),
    revoked: lines.filter(([first]) => first === '@revoked').map((fields) => fields[3] ?? ''),
  };
}

function keyType(key: string): string {
  const bytes = Buffer.from(key, 'base64');
  return bytes.length < 4 ? '' : bytes.subarray(4, 4 + bytes.readUInt32BE(0)).toString('latin1');
}
