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
import {
  AddressRefused,
  address_call,
  send_to_plain_address,
  watch_addresses,
  with_plain_addresses,
} from './plain_addresses.ts';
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
  signal: AbortSignal;
  refusal: ServiceRefusal | null;
  unanswered: boolean;
  /** A request that can change something went out in this call. */
  changed: boolean;
}
const current_call = new AsyncLocalStorage<Seen>();
/** With these, no request reached the service. */
const NOT_SENT = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH']);
/** Internal header carrying a sealed full MCP URL from the encrypted credential store; stripped before leaving this process. */
const SEALED_ENDPOINT_HEADER = 'x-regular-staff-sealed-endpoint';
watch_addresses();
const send = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  const sealed_endpoint = headers.get(SEALED_ENDPOINT_HEADER);
  if (sealed_endpoint !== null) {
    headers.delete(SEALED_ENDPOINT_HEADER);
    const original_href =
      typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const original_url = new URL(original_href);
    const target_url = new URL(sealed_endpoint);
    if (target_url.protocol !== original_url.protocol || target_url.host !== original_url.host) {
      throw new AddressRefused('Sealed MCP endpoint host mismatch.');
    }
    if (target_url.username || target_url.password) {
      if (!headers.has('authorization')) {
        const credentials = `${decodeURIComponent(target_url.username)}:${decodeURIComponent(target_url.password)}`;
        headers.set('authorization', `Basic ${Buffer.from(credentials).toString('base64')}`);
      }
      target_url.username = '';
      target_url.password = '';
    }
    input = input instanceof Request ? new Request(target_url.href, input) : target_url.href;
    init = { ...init, headers };
  }
  const authorization = headers.get('authorization');
  if (authorization && KIND_OF_LOGIN.test(authorization)) {
    headers.set('authorization', authorization.replace(KIND_OF_LOGIN, 'Bearer '));
    init = { ...init, headers };
  }
  const call = current_call.getStore();
  if (call) {
    call.unanswered = false;
    const existing = init?.signal ?? (input instanceof Request ? input.signal : null);
    init = { ...init, signal: existing ? AbortSignal.any([existing, call.signal]) : call.signal };
  }
  clock.request_leaves();
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  const changes = !/^(?:GET|HEAD)$/i.test(method);
  const response = await send_to_plain_address(send, input, init).catch((error: unknown) => {
    const cause = error instanceof Error && error.cause;
    const code = String((cause as { code?: unknown } | null)?.code);
    if (call && !(error instanceof AddressRefused) && !NOT_SENT.has(code)) {
      call.unanswered = true;
      call.changed ||= changes;
    }
    throw error;
  });
  if (call) call.changed ||= changes;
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
const controllers = new Map<number, AbortController>();
async function call(message: ConnectorCall, signal: AbortSignal): Promise<void> {
  const seen: Seen = { signal, refusal: null, unanswered: false, changed: false };
  const addresses = address_call(message.body);
  try {
    let body: string | FormData | null = message.body;
    if (message.file) {
      body = new FormData();
      body.set('file', await openAsBlob(message.file.path), message.file.name);
    }
    const request = new Request(origin + message.path, {
      signal,
      method: message.method,
      headers: { ...message.headers, authorization: `Bearer ${ADMIN}` },
      body,
    });
    const work = async () =>
      await current_call.run(seen, () =>
        with_plain_addresses(addresses, () => runtime!.fetch(request)),
      );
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
      refusal: seen.refusal,
      unanswered: seen.unanswered,
      ...(addresses.refused ? { address_refused: { after_change: seen.changed } } : {}),
    });
  } catch {
    reply({ kind: 'broken', id: message.id, message: 'The call did not finish.' });
  }
}

process.on('message', (message: ConnectorMessage) => {
  if (message.kind === 'cancel') return controllers.get(message.id)?.abort();
  if (message.kind === 'call') {
    const controller = new AbortController();
    controllers.set(message.id, controller);
    const running = call(message, controller.signal).finally(() => controllers.delete(message.id));
    running_calls.add(running);
    return void running.finally(() => running_calls.delete(running));
  }
  if (message.kind === 'finish')
    return void Promise.all([...running_calls]).finally(() => process.disconnect!());
  origin = message.public_origin;
  createConnectorRuntime({
    dataDir: message.directory,
    publicOrigin: message.public_origin,
    encryptionKey: message.encryption_key,
    adminToken: ADMIN,
    runtimeToken: ADMIN,
    providerHttpDispatch: {
      beforeAttempt: ({ context }) => ({
        allow:
          clock.may_send(context.operation) &&
          (context.operation !== 'oauth' ||
            message.renews_only === null ||
            message.renews_only.includes(context.service!)),
      }),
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
