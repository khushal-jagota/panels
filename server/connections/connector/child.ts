/**
 * OpenConnector in its own process. It opens no port: the home sends each call as a message. It
 * never writes to its output, because a line could hold a key.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { subscribe } from 'node:diagnostics_channel';
import { openAsBlob } from 'node:fs';
import type { Socket } from 'node:net';
import { createConnectorRuntime, type ConnectorRuntime } from '@oomol-lab/open-connector';
import { LoginTurns } from '../login_turns.ts';
import { EarlyClock } from './early_clock.ts';
import { circleback } from './circleback.ts';
import { google_contacts } from './google_contacts.ts';
import { LOGIN_HEADER } from './messages.ts';
import type {
  ConnectorCall,
  ConnectorMessage,
  ConnectorReply,
  ServiceRefusal,
} from './messages.ts';

const turns = new LoginTurns();
const clock = new EarlyClock();
const ADMIN = randomBytes(32).toString('hex');
let runtime: ConnectorRuntime | undefined;
let origin = '';

/**
 * Slack and eBay name the kind of their login in the place where other services write "Bearer". The
 * connector repeats that word in a direct request, and then the service refuses it.
 */
const KIND_OF_LOGIN = /^(?:bot|user|User Access Token) (?=\S+$)/;
interface Seen {
  refusal: ServiceRefusal | null;
  unanswered: boolean;
}
const current_call = new AsyncLocalStorage<Seen>();
/** With these, no request reached the service. */
const NOT_SENT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH']);
const send = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  const authorization = headers.get('authorization');
  if (authorization && KIND_OF_LOGIN.test(authorization)) {
    headers.set('authorization', authorization.replace(KIND_OF_LOGIN, 'Bearer '));
    init = { ...init, headers };
  }
  const call = current_call.getStore();
  if (call) call.unanswered = false;
  clock.request_leaves();
  const response = await send(input, init).catch((error: unknown) => {
    const cause = error instanceof Error && error.cause;
    const code = String((cause as { code?: unknown } | null)?.code);
    if (call && !NOT_SENT.has(code)) call.unanswered = true;
    throw error;
  });
  if (call && response.status >= 400)
    call.refusal = { status: response.status, retry_after: response.headers.get('retry-after') };
  return response;
};

// Without its compiled code, SFTP sends small pieces, and the network holds each one back.
subscribe('net.client.socket', (opened) => {
  (opened as { socket: Socket }).socket.setNoDelay(true);
});

const reply = (message: ConnectorReply): void => void process.send?.(message);

const running_calls = new Set<Promise<void>>();
async function call(message: ConnectorCall): Promise<void> {
  const seen: Seen = { refusal: null, unanswered: false };
  try {
    let body: string | FormData | null = message.body;
    if (message.file) {
      body = new FormData();
      body.set('file', await openAsBlob(message.file.path), message.file.name);
    }
    const request = new Request(origin + message.path, {
      method: message.method,
      headers: { ...message.headers, authorization: `Bearer ${ADMIN}` },
      body,
    });
    const work = async () => await current_call.run(seen, () => runtime!.fetch(request));
    const { renews } = message;
    const response = renews
      ? await turns.renew(renews.login, () => clock.renew(renews.expires_at, work))
      : await turns.call(message.headers[LOGIN_HEADER], work);
    if (response === null)
      return reply({ kind: 'broken', id: message.id, message: 'This login is in use.' });
    reply({
      kind: 'answer',
      id: message.id,
      status: response.status,
      body: await response.text(),
      ...seen,
    });
  } catch {
    reply({ kind: 'broken', id: message.id, message: 'The call did not finish.' });
  }
}

process.on('message', (message: ConnectorMessage) => {
  if (message.kind === 'call') {
    const running = call(message);
    running_calls.add(running);
    return void running.finally(() => running_calls.delete(running));
  }
  if (message.kind === 'finish')
    return void Promise.all([...running_calls]).finally(() => process.disconnect());
  origin = message.public_origin;
  createConnectorRuntime({
    dataDir: message.directory,
    publicOrigin: message.public_origin,
    encryptionKey: message.encryption_key,
    adminToken: ADMIN,
    runtimeToken: ADMIN,
    providerHttpDispatch: {
      beforeAttempt: ({ context }) =>
        clock.may_send(context.operation) ? { allow: true } : { allow: false },
    },
    customProviders: [google_contacts, circleback],
    customMcpOAuthClient: { clientName: 'Regular Staff' },
  }).then(
    (created) => {
      runtime = created;
      reply({ kind: 'ready' });
    },
    (error: unknown) => {
      reply({ kind: 'refused', message: error instanceof Error ? error.name : 'unknown' });
      process.exit(1);
    },
  );
});
const stop = () => void Promise.resolve(runtime?.close()).finally(() => process.exit(0));
process.on('SIGTERM', stop);
// The home went away. Nothing else can stop this process then.
process.on('disconnect', stop);
