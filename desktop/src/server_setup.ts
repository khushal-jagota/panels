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
    // A marker finds the answer even if the login shell prints something of its own.
    const upload = await run(
      client,
      'umask 077 && f=$(mktemp) && cat > "$f" && echo "regular-staff-upload $(id -u) $f"',
      request.script,
    );
    const marker = upload.stdout.split('\n').find((line) => line.startsWith('regular-staff-upload '));
    const [, uid, path] = marker?.split(' ') ?? [];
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
    // The run has long quiet stretches: the download and the Tailscale sign-in. Keepalives
    // notice a connection that dropped without a word, so the run ends instead of hanging.
    keepaliveInterval: 15_000,
    keepaliveCountMax: 4,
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
      // Whole lines only, decoded as text across chunk boundaries.
      const lines = () => {
        let pending = '';
        return {
          add(text: string) {
            if (!onLine) return;
            const parts = (pending + text).split('\n');
            pending = parts.pop() ?? '';
            for (const line of parts) onLine(line);
          },
          end() {
            if (onLine && pending) onLine(pending);
          },
        };
      };
      const out = lines();
      const err = lines();
      channel.setEncoding('utf8');
      channel.stderr.setEncoding('utf8');
      channel.on('data', (text: string) => {
        stdout += text;
        out.add(text);
      });
      channel.stderr.on('data', (text: string) => {
        stderr += text;
        err.add(text);
      });
      channel.on('close', (code: number | null) => {
        out.end();
        err.end();
        resolve({ code: code ?? 1, stdout, stderr });
      });
      channel.end(input);
    });
  });
}

function refusal(stderr: string, root: boolean): string {
  const lines = stderr.trim().split('\n');
  // The first refusal is the specific one. Later ones only say that an inner step refused.
  // The sentence after the prefix is what a screen shows.
  const refused = lines.find((line) => / setup refused: /.test(line));
  if (refused) return refused.slice(refused.indexOf(' setup refused: ') + ' setup refused: '.length).trim();
  if (!root && /password is required|incorrect password|not in the sudoers/.test(stderr))
    return 'This account cannot use sudo. Sign in as root, or as an account with sudo.';
  return `The setup stopped: ${lines.at(-1) || 'no reason given'}`;
}

function quote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
