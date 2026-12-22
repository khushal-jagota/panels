// Put a Regular Staff home on a person's own Linux server over SSH.
// The server does the work: scripts/panels_server_setup.sh, the same script that the
// "Rather use a terminal?" command runs. This side checks the server's key, signs in, starts
// the script as a job that outlives the connection, follows it, and signs out.
// The password stays in memory only.
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { connect as openSocket, type Socket } from 'node:net';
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
import { readKnownServer, WORK_LIMIT_MS, type KnownServer } from './known_servers';
import { readMacTailscale, type MacTailscale } from './mac_tailscale';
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
  /** The app's own list of servers, in its data folder. */
  readonly serversFile: string;
  /** The `key` of a `changed-key` result, after the person said that they reinstalled the server. */
  readonly acceptedKey?: ShownServerKey;
  /** Another known_hosts file than the Mac's own. */
  readonly knownHostsFile?: string;
  /** Another Tailscale command than the Mac's own. */
  readonly tailscaleCommand?: readonly string[];
}

/** The usual names of the first account. Each costs one refused sign-in, and servers count those. */
const USERNAMES = ['root', 'ubuntu', 'debian'] as const;
/** OpenSSH's reason to disconnect after too many refused sign-ins on one connection. */
const TOO_MANY_FAILURES = 2;
const JOB = 'regular-staff-setup.service';
const RUN_FOLDER = '/run/regular-staff-setup';
const UPLOAD_LIMIT_MS = 2 * 60_000;
/** The job ends by itself before this. */
const RUN_LIMIT_MS = WORK_LIMIT_MS + 10 * 60_000;
const STOP_LIMIT_MS = 90_000;
const DEVICE_LIMIT_MS = 30_000;
/** The most of one line, and of the end of each stream, that this side keeps. */
const LINE_LIMIT = 4_096;
const STREAM_LIMIT = 65_536;

/** A signed-in connection. */
interface Connection {
  readonly client: Client;
  close(): void;
}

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
  let connection: Connection | undefined;
  try {
    onEvent({ kind: 'step', step: 'signing-in' });
    const server = await readKnownServer(
      { host: request.host, port: request.port ?? 22 },
      { own: request.serversFile, knownHosts: request.knownHostsFile },
      request.acceptedKey,
    );
    const mac = await readMacTailscale(request.tailscaleCommand, signal);
    if (signal.aborted) throw canceledEarly(server);
    if (!mac) throw new SetupEnd('no-tailscale');
    connection = await signIn(request, server, signal);
    const origin = await runSetup(connection.client, request, server, mac, onEvent, signal);
    onEvent({ kind: 'step', step: 'signing-out' });
    return { name: 'done', sentence: SERVER_SETUP_SENTENCES.done, origin };
  } catch (error) {
    return (error instanceof SetupEnd ? error : new SetupEnd('stopped', { detail: String(error) })).result;
  } finally {
    connection?.close();
  }
}

/** Without a sign-in, nothing can stop what an earlier try left behind. */
function canceledEarly(server: KnownServer): SetupEnd {
  return new SetupEnd(server.workingSince() ? 'still-running' : 'canceled');
}

async function signIn(
  request: ServerSetupRequest,
  server: KnownServer,
  signal: AbortSignal,
): Promise<Connection> {
  const refused = request.password === undefined ? 'key-refused' : 'wrong-password';
  for (const [tried, username] of USERNAMES.entries()) {
    try {
      const connection = await connect(request, username, server, signal);
      if (connection) return connection;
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
  server: KnownServer,
  signal: AbortSignal,
): Promise<Connection | undefined> {
  return new Promise<Connection | undefined>((resolve, reject) => {
    if (signal.aborted) return reject(canceledEarly(server));
    const client = new Client();
    // A key file that cannot be read ends this before a connection opens.
    const ownKey = request.password === undefined ? ownPrivateKey() : undefined;
    // ssh2 cannot close a socket that waits for the server's last answer, so this side holds it.
    const socket: Socket = openSocket({ host: request.host, port: request.port ?? 22 });
    const close = () => {
      client.end();
      setTimeout(() => socket.destroy(), 2_000).unref();
    };
    let sawKey = false;
    // Only the first answer counts. A promise ignores the later ones.
    const end = (error: SetupEnd) => {
      reject(error);
      close();
    };
    const refuse = () => {
      resolve(undefined);
      close();
    };
    const lost = (error?: Error) =>
      end(new SetupEnd(sawKey ? 'connection-lost' : 'unreachable', { detail: error?.message }));
    socket.on('error', lost);
    const cancel = () => end(canceledEarly(server));
    signal.addEventListener('abort', cancel, { once: true });

    const config: ConnectConfig = {
      sock: socket,
      username,
      readyTimeout: 30_000,
      // The run has long quiet stretches: the download and the Tailscale sign-in. Keepalives
      // notice a connection that dropped without a word, so the run ends instead of hanging.
      keepaliveInterval: 15_000,
      keepaliveCountMax: 4,
      algorithms: { serverHostKey: knownTypesFirst(server.keyTypes) },
      hostVerifier: (key: Buffer) => {
        sawKey = true;
        try {
          const answer = server.checkKey(key);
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
      config.privateKey = ownKey;
    } else {
      config.authHandler = passwordOnce(username, request.password, refuse, end) as ConnectConfig['authHandler'];
      client.on('change password', () => end(new SetupEnd('password-expired')));
    }

    client.on('ready', () => {
      signal.removeEventListener('abort', cancel);
      resolve({ client, close });
    });
    // ssh2 can report more than one error, and an error without a listener ends the app. These
    // listeners stay for the life of the connection.
    client.on('error', (error: Error & { level?: string; code?: unknown }) => {
      if (error.level === 'agent') return; // ssh2 goes on with the next way to sign in.
      if (error.level === 'client-authentication') return refuse();
      // An SSH agent with many keys: OpenSSH ends the connection after some refused ones.
      if (sawKey && request.password === undefined && error.code === TOO_MANY_FAILURES) return refuse();
      lost(error);
    });
    client.on('close', () => {
      signal.removeEventListener('abort', cancel);
      lost();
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
  server: KnownServer,
  mac: MacTailscale,
  onEvent: (event: ServerSetupEvent) => void,
  signal: AbortSignal,
): Promise<string> {
  const options = [
    '--owner-login',
    mac.login,
    '--tailnet',
    mac.tailnet,
    ...(request.timeZone ? ['--time-zone', request.timeZone] : []),
    ...(request.loginServer ? ['--login-server', request.loginServer] : []),
  ].map(quote);
  const unsafe = new AbortController();
  const stopping = AbortSignal.any([signal, unsafe.signal]);
  const workingBefore = server.workingSince();
  let origin: string | undefined;
  try {
    origin = await followJob(client, request, options, server, mac, onEvent, stopping, () => unsafe.abort());
  } catch (error) {
    if (!stopping.aborted) throw error;
    // The work on the server does not end with this connection, so stop it as well.
    const stopped = await stopJob(client, request, options);
    if (!stopped) {
      server.setWorkingSince(Date.now());
      throw new SetupEnd('still-running');
    }
    server.setWorkingSince(stopped.other ? workingBefore : undefined);
    // An earlier try of this Mac can have started that other job.
    if (stopped.other && workingBefore) throw new SetupEnd('still-running');
    if (stopped.origin === undefined) throw new SetupEnd(signal.aborted ? 'canceled' : 'unsafe-address');
    origin = stopped.origin; // It finished before the cancel reached it.
  }
  if (!origin.endsWith(`.${mac.tailnet}`)) throw new SetupEnd('unsafe-address');
  // A new device reaches this Mac's list some seconds after its sign-in. The home is ready, so
  // a cancel only ends the wait.
  for (let waited = 0; ; waited += 1_000) {
    if (await isDevice(request, origin)) return origin;
    if (signal.aborted || waited >= DEVICE_LIMIT_MS) throw new SetupEnd('not-visible-yet');
    await delay(1_000, undefined, { signal }).catch(() => undefined);
  }
}

/** Upload the script, start its job or join it, and follow it to its own end. */
async function followJob(
  client: Client,
  request: ServerSetupRequest,
  options: readonly string[],
  server: KnownServer,
  mac: MacTailscale,
  onEvent: (event: ServerSetupEvent) => void,
  signal: AbortSignal,
  refuseAddress: () => void,
): Promise<string> {
  // Upload first, so that stdin of the run itself carries only the sudo password.
  // A marker finds the answer even if the login shell prints something of its own.
  const upload = await run(
    client,
    'umask 077 && f=$(mktemp) && cat > "$f" && echo "regular-staff-upload $(id -u) $f"',
    { input: request.script, signal, limit: UPLOAD_LIMIT_MS },
  );
  const marker = upload.stdout.split('\n').find((line) => line.startsWith('regular-staff-upload '));
  const [, uid, path] = marker?.split(' ') ?? [];
  if (upload.code !== 0 || !path) {
    // OpenSSH lets an expired password in, and then runs no command.
    if (EXPIRED.test(upload.stderr)) throw new SetupEnd('password-expired');
    throw new SetupEnd('stopped', {
      detail: `Could not copy the setup script: ${upload.stderr.trim().slice(-LINE_LIMIT)}`,
    });
  }
  const root = asRoot(request, uid);
  const workingBefore = server.workingSince();
  let refusal: SetupEnd | undefined;
  let done: string | undefined;
  let home: string | undefined;
  server.setWorkingSince(Date.now());
  try {
    const result = await run(
      client,
      `${root.prefix}sh ${quote(path)} --detach ${options.join(' ')}; s=$?; rm -f ${quote(path)}; exit $s`,
      {
        input: root.input,
        signal,
        limit: RUN_LIMIT_MS,
        onLine: (text) => {
          const line = readSetupLine(text);
          switch (line.kind) {
            case 'open': {
              const address = safeTailscalePage(line.address, request.loginServer);
              return address ? onEvent({ ...line, address }) : refuseAddress();
            }
            case 'done':
              done = line.origin;
              return;
            case 'home':
              home = line.origin;
              return;
            case 'refused':
              refusal = new SetupEnd(line.name, { detail: line.sentence });
              return;
            case 'waiting':
              return;
            default:
              onEvent(line);
          }
        },
      },
    );
    if (done === undefined && !refusal) {
      // Nothing started, for example because sudo refused.
      server.setWorkingSince(workingBefore);
      throw withoutReport(result.stderr);
    }
  } catch (error) {
    // The report counts, also if the connection ended right after it.
    if (done === undefined && !refusal) throw error;
  }
  // "busy" is about somebody else's setup.
  server.setWorkingSince(refusal?.result.name === 'busy' ? workingBefore : undefined);
  if (done !== undefined) return done;
  if (refusal!.result.name === 'home-exists' && home?.endsWith(`.${mac.tailnet}`) && (await isDevice(request, home)))
    throw new SetupEnd('home-exists', { detail: refusal!.result.detail, origin: home });
  throw refusal!;
}

async function isDevice(request: ServerSetupRequest, origin: string): Promise<boolean> {
  const devices = (await readMacTailscale(request.tailscaleCommand))?.devices ?? [];
  return devices.some((name) => origin === `https://${name}`);
}

/** How to run a command as root, and what it reads on stdin first. */
function asRoot(request: ServerSetupRequest, uid: string | undefined) {
  if (uid === '0') return { prefix: '', input: '' };
  // sudo's answers are read below, so they must not come in the server's own language.
  return request.password === undefined
    ? { prefix: 'LC_ALL=C sudo -n ', input: '' }
    : { prefix: "LC_ALL=C sudo -S -p '' ", input: `${request.password}\n` };
}

/** Stop the job of this request, but no `other` that runs. Undefined if it can still run. */
async function stopJob(
  client: Client,
  request: ServerSetupRequest,
  options: readonly string[],
): Promise<{ readonly origin?: string; readonly other: boolean } | undefined> {
  // The lock waits for a start that is under way. The script saves the options of the job, and a
  // job with the same options is the one that this request started or would join.
  const stop = `exec </dev/null
cd ${RUN_FOLDER} 2>/dev/null || exit 0
exec 9>start.lock
flock -w 60 9 || exit 1
runs() {
  case "$(systemctl show --property=ActiveState --value ${JOB})" in inactive | failed) return 1 ;; esac
}
if [ "$(cat options 2>/dev/null)" != "$(printf "%s\\n" "$@")" ]; then
  if runs; then echo other; fi
  exit 0
fi
if runs; then
  s=0
  systemctl stop --no-block ${JOB} || s=$?
  # 5 means that the job ended by itself just before.
  case $s in 0 | 5) ;; *) exit 1 ;; esac
  # A job that is at its end can still report a ready home.
  for second in 1 2 3; do if runs; then sleep 1; fi; done
fi
# An old result can be about a home that is gone.
if [ -e "$(getent passwd panels | cut -d: -f6)/.local/share/panels-home" ]; then cat result 2>/dev/null; fi
exit 0`;
  const limits = { signal: new AbortController().signal, limit: STOP_LIMIT_MS };
  try {
    const { stdout } = await run(client, 'id -u', { ...limits, input: '' });
    const root = asRoot(request, stdout.trim().split('\n').at(-1));
    const answer = await run(client, `${root.prefix}sh -c ${quote(stop)} sh ${options.join(' ')}`, {
      ...limits,
      input: root.input,
    });
    if (answer.code !== 0) return undefined;
    const lines = answer.stdout.split('\n');
    const done = lines.map(readSetupLine).find((line) => line.kind === 'done');
    return { other: lines.includes('other'), ...(done?.kind === 'done' && { origin: done.origin }) };
  } catch {
    return undefined;
  }
}

/** Run one command. Rejects with `connection-lost` or `canceled` if it does not come to its own end. */
function run(
  client: Client,
  command: string,
  options: {
    readonly input: string;
    readonly signal: AbortSignal;
    readonly limit: number;
    readonly onLine?: (line: string) => void;
  },
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const { input, signal, limit, onLine } = options;
  return new Promise((resolve, reject) => {
    let open: ClientChannel | undefined;
    let ended = false;
    const end = (settle: () => void) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      client.off('close', lost);
      client.off('error', lost);
      settle();
      open?.close();
    };
    const cancel = () => end(() => reject(new SetupEnd('canceled')));
    const lost = (error?: Error) =>
      end(() => reject(new SetupEnd('connection-lost', { detail: error?.message })));
    const timer = setTimeout(lost, limit, new Error('The server did not finish the command in time'));
    if (signal.aborted) return cancel();
    signal.addEventListener('abort', cancel, { once: true });
    client.on('close', lost);
    client.on('error', lost);
    const started = (error: Error | undefined, channel: ClientChannel) => {
      if (error) return lost(error);
      open = channel;
      channel.on('error', lost);
      if (ended) return void channel.close();
      const out = keepOutput((line) => ended || onLine?.(line));
      const err = keepOutput((line) => ended || onLine?.(line));
      channel.setEncoding('utf8');
      channel.stderr.setEncoding('utf8');
      channel.on('data', out.add);
      channel.stderr.on('data', err.add);
      channel.on('close', (code: number | null | undefined) => {
        const [stdout, stderr] = [out.end(), err.end()];
        // A command that ended has a code, or null if a signal ended it.
        if (code === undefined) lost();
        else end(() => resolve({ code: code ?? 1, stdout, stderr }));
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

/** Whole lines, across chunk boundaries, and the end of the stream. A server cannot fill the memory. */
function keepOutput(onLine: (line: string) => void) {
  let pending = '';
  let kept = '';
  return {
    add(text: string) {
      kept = (kept + text).slice(-STREAM_LIMIT);
      const parts = text.split('\n');
      for (const [index, part] of parts.entries()) {
        if (index > 0) {
          onLine(pending);
          pending = '';
        }
        pending = (pending + part).slice(0, LINE_LIMIT);
      }
    },
    end(): string {
      if (pending) onLine(pending);
      return kept;
    },
  };
}

const EXPIRED = /password (has |is )?expired|change your password|password change required/i;

/** The script reports its own refusals. This is for an end before it, such as sudo's. */
function withoutReport(stderr: string): SetupEnd {
  const detail = (stderr.trim().split('\n').at(-1) ?? '').slice(0, LINE_LIMIT);
  if (EXPIRED.test(stderr)) return new SetupEnd('password-expired', { detail });
  if (/password is required|incorrect password|not in the sudoers|no password was provided|not allowed to/.test(stderr))
    return new SetupEnd('not-an-administrator', { detail });
  return new SetupEnd('stopped', { detail });
}

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
