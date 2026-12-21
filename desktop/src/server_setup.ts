// Put a Regular Staff home on a person's own Linux server over one SSH session.
// The server does the work: scripts/panels_server_setup.sh, the same script that the
// "Rather use a terminal?" command runs. This side signs in, runs it, turns its progress
// lines into events for a screen, and signs out. The password stays in memory only.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Client, utils, type ClientChannel, type ConnectConfig } from 'ssh2';
import { setupLineEvent, type ServerSetupEvent } from './server_setup_lines';

export type { ServerSetupEvent, ServerSetupStep } from './server_setup_lines';

export interface ServerSetupRequest {
  readonly host: string;
  readonly port?: number;
  readonly username: string;
  /** Absent: sign in with the Mac's own key, from its SSH agent or ~/.ssh. */
  readonly password?: string;
  /** The person's IANA time zone, for the home's daily attention. */
  readonly timeZone?: string;
  /** A self-hosted Tailscale control server, such as Headscale. */
  readonly loginServer?: string;
  /** The text of scripts/panels_server_setup.sh. */
  readonly script: string;
}

/** The script bundled with the app, or the checkout's copy when the app runs from source. */
export function readSetupScript(): Promise<string> {
  const bundled = process.resourcesPath ? join(process.resourcesPath, 'panels_server_setup.sh') : '';
  return readFile(
    bundled && existsSync(bundled) ? bundled : join(__dirname, '../../scripts/panels_server_setup.sh'),
    'utf8',
  );
}

export async function setUpServer(
  request: ServerSetupRequest,
  onEvent: (event: ServerSetupEvent) => void,
): Promise<{ readonly origin: string }> {
  const client = new Client();
  onEvent({ kind: 'step', step: 'signing-in' });
  try {
    await connect(client, request, onEvent);
    // Upload first, so that stdin of the run itself carries only the sudo password.
    const upload = await run(client, 'umask 077 && f=$(mktemp) && cat > "$f" && echo "$(id -u) $f"', request.script);
    const [uid, path] = upload.stdout.trim().split(' ');
    if (upload.code !== 0 || !path) throw new Error(`Could not copy the setup script: ${upload.stderr.trim()}`);
    const options = [
      ...(request.timeZone ? ['--time-zone', request.timeZone] : []),
      ...(request.loginServer ? ['--login-server', request.loginServer] : []),
    ].map(quote);
    const asRoot = uid === '0' ? '' : request.password === undefined ? 'sudo -n ' : "sudo -S -p '' ";
    const command = `${asRoot}sh ${quote(path)} ${options.join(' ')}; s=$?; rm -f ${quote(path)}; exit $s`;
    let origin: string | undefined;
    const result = await run(
      client,
      command,
      asRoot.startsWith('sudo -S') ? `${request.password}\n` : '',
      (line) => {
        const event = setupLineEvent(line);
        // The run ends with signing out, so done waits until then.
        if (event.kind === 'done') origin = event.origin;
        else onEvent(event);
      },
    );
    if (result.code !== 0 || origin === undefined) throw new Error(refusal(result.stderr, uid === '0'));
    onEvent({ kind: 'step', step: 'signing-out' });
    onEvent({ kind: 'done', origin });
    return { origin };
  } finally {
    client.end();
  }
}

function connect(
  client: Client,
  request: ServerSetupRequest,
  onEvent: (event: ServerSetupEvent) => void,
): Promise<void> {
  const config: ConnectConfig = {
    host: request.host,
    port: request.port ?? 22,
    username: request.username,
    readyTimeout: 30_000,
    hostVerifier: (key: Buffer) => {
      const digest = createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
      onEvent({ kind: 'host-key', fingerprint: `SHA256:${digest}` });
      return true;
    },
  };
  if (request.password !== undefined) {
    config.password = request.password;
    config.tryKeyboard = true;
  } else {
    config.agent = process.env.SSH_AUTH_SOCK;
    config.privateKey = ownPrivateKey();
  }
  return new Promise((resolve, reject) => {
    client.on('keyboard-interactive', (_name, _instructions, _language, prompts, finish) =>
      finish(prompts.map(() => request.password ?? '')),
    );
    client.once('ready', () => resolve());
    client.once('error', (error) =>
      reject(
        new Error(
          (error as { level?: string }).level === 'client-authentication'
            ? 'The server refused the sign-in. Check the address and password.'
            : `Could not reach the server: ${error.message}`,
        ),
      ),
    );
    client.connect(config);
  });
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

function run(
  client: Client,
  command: string,
  input: string,
  onLine?: (line: string) => void,
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    client.exec(command, (error: Error | undefined, channel: ClientChannel) => {
      if (error) return reject(error);
      let stdout = '';
      let stderr = '';
      let pending = '';
      channel.on('data', (data: Buffer) => {
        stdout += data.toString();
        if (!onLine) return;
        pending += data.toString();
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) onLine(line);
      });
      channel.stderr.on('data', (data: Buffer) => {
        stderr += data.toString();
        if (onLine) for (const line of data.toString().split('\n')) if (line) onLine(line);
      });
      channel.on('close', (code: number | null) => {
        if (onLine && pending) onLine(pending);
        resolve({ code: code ?? 1, stdout, stderr });
      });
      channel.end(input);
    });
  });
}

function refusal(stderr: string, root: boolean): string {
  const lines = stderr.trim().split('\n');
  // The first refusal is the specific one. Later ones only say that an inner step refused.
  const refused = lines.find((line) => / setup refused: /.test(line));
  if (refused) return refused.trim();
  if (!root && /password is required|incorrect password|not in the sudoers/.test(stderr))
    return 'This account cannot use sudo. Sign in as root, or as an account with sudo.';
  return `The setup stopped: ${lines.at(-1) || 'no reason given'}`;
}

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
