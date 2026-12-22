// Put a Regular Staff home on a person's own Linux server over SSH.
// The server does the work: scripts/panels_server_setup.sh, the same script that the
// "Rather use a terminal?" command runs. This side checks the server's key, signs in, starts
// the script as a job that outlives the connection, follows it, and signs out.
// The password stays in memory only.
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  Client,
  utils,
  type AlgorithmList,
  type AnyAuthMethod,
  type AuthenticationType,
  type ClientChannel,
  type ConnectConfig,
  type ServerHostKeyAlgorithm,
} from 'ssh2';
import { readMacTailscale, type MacTailscale } from './mac_tailscale';
import { readServerKeys, serverKeyAddress, type ServerKeys } from './server_keys';
import { readSetupLine, safeTailscalePage, type ServerSetupEvent } from './server_setup_lines';
import { SERVER_SETUP_SENTENCES, SetupEnd, type ServerSetupResult, type ShownServerKey } from './server_setup_results';

export type { ServerSetupEvent, ServerSetupStep } from './server_setup_lines';
export type { ServerSetupResult, ServerSetupResultName, ShownServerKey } from './server_setup_results';

export interface ServerSetupRequest {
  readonly host: string;
  readonly port?: number;
  /** Absent: sign in with the Mac's own key, from its SSH agent or ~/.ssh. */
  readonly password?: string;
  /** The person's IANA time zone, for the home's daily attention. */
  readonly timeZone?: string;
  /** A self-hosted Tailscale control server, such as Headscale. */
  readonly loginServer?: string;
  /** The text of scripts/panels_server_setup.sh. */
  readonly script: string;
  /** The app's own list of server keys, in its data folder. */
  readonly keysFile: string;
  /** The `key` of a `changed-key` result, after the person said that they reinstalled the server. */
  readonly acceptedKey?: ShownServerKey;
  /** Another known_hosts file than the Mac's own. */
  readonly knownHostsFile?: string;
  /** Another Tailscale command than the Mac's own. */
  readonly tailscaleCommand?: readonly string[];
}

/** The usual names of the first account. Each costs one refused sign-in, and servers count those. */
const USERNAMES = ['root', 'ubuntu', 'debian'] as const;
const JOB = 'regular-staff-setup.service';
const START_LOCK = '/run/regular-staff-setup/start.lock';
const STOP_LIMIT_MS = 90_000;
const DEVICE_LIMIT_MS = 30_000;

/** The script bundled with the app, or the checkout's copy when the app runs from source. */
export function readSetupScript(): Promise<string> {
  const bundled = process.resourcesPath ? join(process.resourcesPath, 'panels_server_setup.sh') : '';
  return readFile(
    bundled && existsSync(bundled) ? bundled : join(__dirname, '../../scripts/panels_server_setup.sh'),
    'utf8',
  );
}

/** Always resolves, with one named result. Abort the signal to cancel, also on the server. */
export async function setUpServer(
  request: ServerSetupRequest,
  onEvent: (event: ServerSetupEvent) => void,
  signal: AbortSignal = new AbortController().signal,
): Promise<ServerSetupResult> {
  let client: Client | undefined;
  try {
    onEvent({ kind: 'step', step: 'signing-in' });
    const mac = await readMacTailscale(request.tailscaleCommand, signal);
    if (signal.aborted) throw new SetupEnd('canceled');
    if (!mac) throw new SetupEnd('no-tailscale');
    client = await signIn(request, signal);
    const origin = await runSetup(client, request, mac, onEvent, signal);
    onEvent({ kind: 'step', step: 'signing-out' });
    return { name: 'done', sentence: SERVER_SETUP_SENTENCES.done, origin };
  } catch (error) {
    return (error instanceof SetupEnd ? error : new SetupEnd('stopped', { detail: String(error) })).result;
  } finally {
    if (client) close(client);
  }
}

/** A server that no longer answers would keep the socket open. */
function close(client: Client): void {
  client.end();
  setTimeout(() => client.destroy(), 2_000).unref();
}

async function signIn(request: ServerSetupRequest, signal: AbortSignal): Promise<Client> {
  const address = serverKeyAddress(request.host, request.port ?? 22);
  const keys = await readServerKeys(
    address,
    { own: request.keysFile, knownHosts: request.knownHostsFile },
    request.acceptedKey,
  );
  const refused = request.password === undefined ? 'key-refused' : 'wrong-password';
  for (const [tried, username] of USERNAMES.entries()) {
    try {
      const client = await connect(request, username, keys, signal);
      if (client) return client;
    } catch (error) {
      // A server that stops answering after a refused sign-in blocks this Mac for a while.
      const name = error instanceof SetupEnd ? error.result.name : undefined;
      if (tried > 0 && (name === 'unreachable' || name === 'connection-lost')) throw new SetupEnd(refused);
      throw error;
    }
  }
  throw new SetupEnd(refused);
}

/** One connection for one user name. Undefined if the server refused the sign-in. */
function connect(
  request: ServerSetupRequest,
  username: string,
  keys: ServerKeys,
  signal: AbortSignal,
): Promise<Client | undefined> {
  const client = new Client();
  return new Promise<Client | undefined>((resolve, reject) => {
    let sawKey = false;
    // Only the first answer counts. A promise ignores the later ones.
    const end = (error: SetupEnd) => {
      reject(error);
      close(client);
    };
    const refuse = () => {
      resolve(undefined);
      close(client);
    };
    const cancel = () => end(new SetupEnd('canceled'));
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });

    const config: ConnectConfig = {
      host: request.host,
      port: request.port ?? 22,
      username,
      readyTimeout: 30_000,
      // The run has long quiet stretches: the download and the Tailscale sign-in. Keepalives
      // notice a connection that dropped without a word, so the run ends instead of hanging.
      keepaliveInterval: 15_000,
      keepaliveCountMax: 4,
      algorithms: { serverHostKey: knownTypesFirst(keys.knownTypes) },
      hostVerifier: (key: Buffer) => {
        sawKey = true;
        try {
          const answer = keys.check(key);
          if (answer === 'trusted') return true;
          end(new SetupEnd('changed-key', { key: answer }));
        } catch (error) {
          end(new SetupEnd('stopped', { detail: `The server's key could not be saved: ${String(error)}` }));
        }
        return false;
      },
    };
    if (request.password === undefined) {
      config.agent = process.env.SSH_AUTH_SOCK;
      config.privateKey = ownPrivateKey();
    } else {
      config.authHandler = passwordOnce(username, request.password, refuse, end) as ConnectConfig['authHandler'];
      client.on('change password', () => end(new SetupEnd('password-expired')));
    }

    client.on('ready', () => {
      signal.removeEventListener('abort', cancel);
      resolve(client);
    });
    // ssh2 can report more than one error, and an error without a listener ends the app. These
    // listeners stay for the life of the connection.
    client.on('error', (error: Error & { level?: string }) => {
      if (error.level === 'agent') return; // ssh2 goes on with the next way to sign in.
      if (error.level === 'client-authentication') return refuse();
      end(new SetupEnd(sawKey ? 'connection-lost' : 'unreachable', { detail: error.message }));
    });
    client.on('close', () => {
      signal.removeEventListener('abort', cancel);
      end(new SetupEnd(sawKey ? 'connection-lost' : 'unreachable'));
    });
    client.connect(config);
  });
}

/** Send the password at most once on a connection, in the way that the server offers. */
function passwordOnce(
  username: string,
  password: string,
  refuse: () => void,
  end: (error: SetupEnd) => void,
) {
  let sent = false;
  const answer: Extract<AnyAuthMethod, { type: 'keyboard-interactive' }>['prompt'] = (
    _name,
    instructions,
    _language,
    prompts,
    finish,
  ) => {
    const [only] = prompts;
    const text = [instructions, ...prompts.map((prompt) => prompt.prompt)].join(' ');
    const asksForPassword =
      prompts.length === 1 && only?.echo === false && /passw/i.test(only.prompt) &&
      !/one.?time|\b(otp|code|token|new|current)\b/i.test(only.prompt);
    if (asksForPassword && !sent) {
      sent = true;
      return finish([password]);
    }
    if (sent && /\b(new|current|change|expired)\b/i.test(text)) return end(new SetupEnd('password-expired'));
    if (sent && asksForPassword) return refuse();
    end(new SetupEnd('no-password-sign-in'));
  };
  let asked = false;
  return (methods: AuthenticationType[] | null, partial: boolean | null): AnyAuthMethod | false => {
    // The first request carries no password. Its refusal lists the ways to sign in.
    if (!asked) {
      asked = true;
      return { type: 'none', username };
    }
    if (partial) end(new SetupEnd('no-password-sign-in'));
    else if (sent) refuse();
    else if (methods?.includes('password')) {
      sent = true;
      return { type: 'password', username, password };
    } else if (methods?.includes('keyboard-interactive'))
      return { type: 'keyboard-interactive', username, prompt: answer };
    else end(new SetupEnd('no-password-sign-in'));
    return false;
  };
}

/** ssh2 accepts patterns here and skips the ones it does not support. Its types leave that out. */
function knownTypesFirst(types: readonly string[]): AlgorithmList<ServerHostKeyAlgorithm> {
  const patterns = types.map((type) =>
    type === 'ssh-rsa' ? /^(rsa-sha2-\d+|ssh-rsa)$/ : new RegExp(`^${type.replace(/[^\w-]/g, '\\$&')}$`),
  );
  return { remove: patterns, prepend: patterns } as unknown as AlgorithmList<ServerHostKeyAlgorithm>;
}

/** The Mac's first unencrypted default key. The SSH agent covers the others. */
function ownPrivateKey(): Buffer | undefined {
  for (const name of ['id_ed25519', 'id_ecdsa', 'id_rsa']) {
    const path = join(homedir(), '.ssh', name);
    if (!existsSync(path)) continue;
    const key = readFileSync(path);
    // A key with a passphrase does not parse without it.
    if (!(utils.parseKey(key) instanceof Error)) return key;
  }
  return undefined;
}

/** Run the script on the server until it ends, and give the home's address. */
async function runSetup(
  client: Client,
  request: ServerSetupRequest,
  mac: MacTailscale,
  onEvent: (event: ServerSetupEvent) => void,
  signal: AbortSignal,
): Promise<string> {
  // Upload first, so that stdin of the run itself carries only the sudo password.
  // A marker finds the answer even if the login shell prints something of its own.
  const upload = await run(
    client,
    'umask 077 && f=$(mktemp) && cat > "$f" && echo "regular-staff-upload $(id -u) $f"',
    { input: request.script, signal },
  );
  const marker = upload.stdout.split('\n').find((line) => line.startsWith('regular-staff-upload '));
  const [, uid, path] = marker?.split(' ') ?? [];
  if (upload.code !== 0 || !path) {
    // OpenSSH lets an expired password in, and then runs no command.
    if (EXPIRED.test(upload.stderr)) throw new SetupEnd('password-expired');
    throw new SetupEnd('stopped', { detail: `Could not copy the setup script: ${upload.stderr.trim()}` });
  }
  const options = [
    '--detach',
    '--owner-login',
    mac.login,
    '--tailnet',
    mac.tailnet,
    ...(request.timeZone ? ['--time-zone', request.timeZone] : []),
    ...(request.loginServer ? ['--login-server', request.loginServer] : []),
  ].map(quote);
  // sudo's answers are read below, so they must not come in the server's own language.
  const asRoot = uid === '0' ? '' : `LC_ALL=C sudo ${request.password === undefined ? '-n' : "-S -p ''"} `;
  const sudoInput = asRoot && request.password !== undefined ? `${request.password}\n` : '';

  let end: SetupEnd | undefined;
  let origin: string | undefined;
  const unsafe = new AbortController();
  const devices = async () => (await readMacTailscale(request.tailscaleCommand, signal))?.devices ?? [];
  try {
    const result = await run(
      client,
      `${asRoot}sh ${quote(path)} ${options.join(' ')}; s=$?; rm -f ${quote(path)}; exit $s`,
      {
        input: sudoInput,
        signal: AbortSignal.any([signal, unsafe.signal]),
        onLine: (text) => {
          const line = readSetupLine(text);
          switch (line.kind) {
            case 'open': {
              const address = safeTailscalePage(line.address, request.loginServer);
              if (address) return onEvent({ ...line, address });
              return unsafe.abort();
            }
            case 'done':
            case 'home':
              origin = line.origin;
              return;
            case 'refused':
              end = new SetupEnd(line.name, { detail: line.sentence });
              return;
            case 'waiting':
              return;
            default:
              onEvent(line);
          }
        },
      },
    );
    if (end?.result.name === 'home-exists') {
      const found = origin !== undefined && isDevice(origin, await devices()) ? { origin } : {};
      throw new SetupEnd('home-exists', { ...end.result, ...found });
    }
    if (end) throw end;
    if (result.code !== 0 || origin === undefined) throw withoutReport(result.stderr);
  } catch (error) {
    // The work on the server does not end with this connection, so stop it as well.
    if (!unsafe.signal.aborted && !signal.aborted) throw error;
    const stopped = await stopJob(client, asRoot, sudoInput);
    throw new SetupEnd(!stopped ? 'still-running' : signal.aborted ? 'canceled' : 'unsafe-address');
  }
  // A new device reaches this Mac's list some seconds after its sign-in.
  for (let waited = 0; ; waited += 1_000) {
    if (isDevice(origin, await devices())) return origin;
    if (signal.aborted) throw new SetupEnd('canceled');
    if (waited >= DEVICE_LIMIT_MS) throw new SetupEnd('unsafe-address');
    await delay(1_000, undefined, { signal }).catch(() => undefined);
  }
}

function isDevice(origin: string, devices: readonly string[]): boolean {
  return devices.some((name) => origin === `https://${name}`);
}

/** Whether no setup runs on the server any more, or one is on its way to its end. */
async function stopJob(client: Client, asRoot: string, input: string): Promise<boolean> {
  // The lock waits for a start that is under way. Exit code 66 is flock's for a missing folder,
  // and 5 is systemctl's for a missing job: there is nothing to stop.
  const stop = `exec </dev/null; flock -w 60 ${START_LOCK} systemctl stop --no-block ${JOB}`;
  try {
    const { code } = await run(client, `${asRoot}sh -c ${quote(stop)}`, {
      input,
      signal: AbortSignal.timeout(STOP_LIMIT_MS),
    });
    return code === 0 || code === 5 || code === 66;
  } catch {
    return false;
  }
}

/** Run one command. Rejects with `connection-lost` or `canceled` if it does not come to its own end. */
function run(
  client: Client,
  command: string,
  options: { readonly input: string; readonly signal: AbortSignal; readonly onLine?: (line: string) => void },
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const { input, signal, onLine } = options;
  return new Promise((resolve, reject) => {
    let open: ClientChannel | undefined;
    const cancel = () => {
      reject(new SetupEnd('canceled'));
      open?.close();
    };
    const lost = () => reject(new SetupEnd('connection-lost'));
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    client.once('close', lost);
    const started = (error: Error | undefined, channel: ClientChannel) => {
      if (error) return reject(new SetupEnd('connection-lost', { detail: error.message }));
      open = channel;
      if (signal.aborted) return void channel.close();
      let stdout = '';
      let stderr = '';
      // Whole lines only, decoded as text across chunk boundaries.
      const lines = () => {
        let pending = '';
        return {
          add(text: string) {
            if (!onLine) return;
            const parts = (pending + text).split('\n');
            pending = parts.pop() ?? '';
            for (const line of parts) if (!signal.aborted) onLine(line);
          },
          end() {
            if (onLine && pending && !signal.aborted) onLine(pending);
          },
        };
      };
      const out = lines();
      const err = lines();
      channel.setEncoding('utf8');
      channel.stderr.setEncoding('utf8');
      channel.on('error', lost);
      channel.on('data', (text: string) => {
        stdout += text;
        out.add(text);
      });
      channel.stderr.on('data', (text: string) => {
        stderr += text;
        err.add(text);
      });
      channel.on('close', (code: number | null | undefined) => {
        signal.removeEventListener('abort', cancel);
        client.off('close', lost);
        out.end();
        err.end();
        // A command that ended has a code, or null if a signal ended it.
        if (code === undefined) lost();
        else resolve({ code: code ?? 1, stdout, stderr });
      });
      channel.end(input);
    };
    try {
      client.exec(command, started);
    } catch {
      lost(); // The connection closed between two commands.
    }
  });
}

const EXPIRED = /password (has |is )?expired|change your password|password change required/i;

/** The script reports its own refusals. This is for an end before it, such as sudo's. */
function withoutReport(stderr: string): SetupEnd {
  const detail = stderr.trim().split('\n').at(-1) ?? '';
  if (EXPIRED.test(stderr)) return new SetupEnd('password-expired', { detail });
  if (/password is required|incorrect password|not in the sudoers|no password was provided|not allowed to/.test(stderr))
    return new SetupEnd('not-an-administrator', { detail });
  return new SetupEnd('stopped', { detail });
}

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
