// What the app remembers of each server: the key it showed, so that a password goes only to the
// same server again, and whether a setup may still run there.
// The Mac's own known_hosts is read, never written. The app keeps its own list beside it.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type { ShownServerKey } from './server_setup_results';

interface Remembered {
  /** The server's public key, in base64 as in known_hosts. */
  readonly key?: string;
  /** When a setup started there, in milliseconds, if this Mac did not see its end. */
  readonly workingSince?: number;
}

/** The longest that a setup works on a server: two hours, and twenty minutes to stop. */
export const WORK_LIMIT_MS = 140 * 60_000;

export interface KnownServer {
  /** Key types that this Mac knows for the server. Asking for them first avoids a false alarm. */
  readonly keyTypes: readonly string[];
  /** Whether the password can go to the server with this key. A first key is saved before the answer. */
  checkKey(key: Buffer): 'trusted' | ShownServerKey;
  /** When a setup that can still work there started. */
  workingSince(): number | undefined;
  setWorkingSince(time: number | undefined): void;
}

/** The form that known_hosts uses for a server. */
function knownHostsName(host: string, port: number): string {
  const name = host.toLowerCase();
  return port === 22 ? name : `[${name}]:${port}`;
}

export async function readKnownServer(
  server: { readonly host: string; readonly port: number },
  files: { readonly own: string; readonly knownHosts?: string },
  accepted?: ShownServerKey,
): Promise<KnownServer> {
  const address = knownHostsName(server.host, server.port);
  const remembered = () => {
    const all = readOwn(files.own);
    return Object.hasOwn(all, address) ? all[address] : undefined;
  };
  const remember = (more: { key?: string; workingSince?: number | undefined }) => {
    const text = JSON.stringify({ ...readOwn(files.own), [address]: { ...remembered(), ...more } }, null, 2);
    mkdirSync(dirname(files.own), { recursive: true });
    writeFileSync(`${files.own}.next`, text, { mode: 0o600 });
    renameSync(`${files.own}.next`, files.own);
  };
  // The app's own entry wins: the person accepted a key that known_hosts can still contradict.
  const saved = remembered()?.key;
  const mac = await knownHostsKeys(address, files.knownHosts ?? join(homedir(), '.ssh/known_hosts'));
  let known: readonly string[] = saved === undefined ? mac.keys : [saved];
  return {
    keyTypes: known.map(keyType),
    checkKey(key) {
      const text = key.toString('base64');
      const digest = createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
      const shown = { address, fingerprint: `SHA256:${digest}` };
      // The person's answer is about one key. Any other key is a new question.
      const answered = accepted?.address === address;
      const agreed = answered && accepted.fingerprint === shown.fingerprint;
      if (mac.revoked.includes(text) || (answered && !agreed)) return shown;
      if (known.includes(text)) return 'trusted';
      if (known.length > 0 && !agreed) return shown;
      remember({ key: text });
      known = [text];
      return 'trusted';
    },
    workingSince() {
      const since = remembered()?.workingSince;
      return since !== undefined && Date.now() - since < WORK_LIMIT_MS ? since : undefined;
    },
    setWorkingSince(time) {
      if (time !== remembered()?.workingSince) remember({ workingSince: time });
    },
  };
}

/** A list that cannot be read must stop the setup. An empty one would trust any server. */
function readOwn(path: string): Record<string, Remembered> {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, Remembered>) : {};
}

/** ssh-keygen reads every form of known_hosts: hashed names, patterns and ports. */
async function knownHostsKeys(
  address: string,
  path: string,
): Promise<{ readonly keys: readonly string[]; readonly revoked: readonly string[] }> {
  if (!existsSync(path)) return { keys: [], revoked: [] };
  const { stdout } = await promisify(execFile)('/usr/bin/ssh-keygen', ['-F', address, '-f', path], {
    timeout: 10_000,
    killSignal: 'SIGKILL',
  }).catch((error: { code?: unknown; stderr?: string }) => {
    // Exit code 1 without a message means that the file does not name this server.
    if (error.code === 1 && !error.stderr) return { stdout: '' };
    throw error;
  });
  const lines = stdout.split('\n').map((line) => line.trim().split(/\s+/));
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
