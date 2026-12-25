/**
 * OpenConnector in its own process. It opens no port: the home sends each call as a message. It
 * never writes to its output, because a line could hold a key.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomBytes } from 'node:crypto';
import { createConnectorRuntime, type ConnectorRuntime } from '@oomol-lab/open-connector';
import type {
  ConnectorCall,
  ConnectorMessage,
  ConnectorReply,
  ServiceRefusal,
} from './messages.ts';

const ADMIN = randomBytes(32).toString('hex');
let runtime: ConnectorRuntime | undefined;
let origin = '';

/**
 * Slack and eBay name the kind of their login in the place where other services write "Bearer". The
 * connector repeats that word in a direct request, and then the service refuses it.
 */
const KIND_OF_LOGIN = /^(?:bot|user|User Access Token) (?=\S+$)/;
const current_call = new AsyncLocalStorage<{ refusal: ServiceRefusal | null }>();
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
  const response = await send(input, init);
  const call = current_call.getStore();
  if (call && response.status >= 400)
    call.refusal = { status: response.status, retry_after: response.headers.get('retry-after') };
  return response;
};

const reply = (message: ConnectorReply): void => void process.send?.(message);

async function call(message: ConnectorCall): Promise<void> {
  const seen: { refusal: ServiceRefusal | null } = { refusal: null };
  try {
    const request = new Request(origin + message.path, {
      method: message.method,
      headers: { ...message.headers, authorization: `Bearer ${ADMIN}` },
      body: message.body,
    });
    const response = await current_call.run(seen, () => runtime!.fetch(request));
    reply({
      kind: 'answer',
      id: message.id,
      status: response.status,
      body: await response.text(),
      refusal: seen.refusal,
    });
  } catch {
    reply({ kind: 'broken', id: message.id, message: 'The call did not finish.' });
  }
}

process.on('message', (message: ConnectorMessage) => {
  if (message.kind === 'call') return void call(message);
  origin = message.public_origin;
  createConnectorRuntime({
    dataDir: message.directory,
    publicOrigin: message.public_origin,
    encryptionKey: message.encryption_key,
    adminToken: ADMIN,
    runtimeToken: ADMIN,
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
