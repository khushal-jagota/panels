/** What a chart script can call. This runs in the child process and receives no database or credential key. */
import { registerHooks } from 'node:module';
import { ScriptFailure } from '../../script_runner/child_contracts.ts';
import type { ChildHelpers, ChildKit } from '../../script_runner/child_contracts.ts';
import { parse_runtime_json, stringify_runtime_json } from '../../script_runner/json.ts';
import { FAILED_REPLY_EXCERPT_CHARACTERS } from '../configuration.ts';
import { failure } from '../contracts.ts';

// Stored collector scripts survive release-directory changes, so this built-in module resolves
// against the active child runtime.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^(?:regular-staff|panels):attention$/.test(specifier)) {
      return {
        url: new URL('../../attention/collection.ts', import.meta.url).href,
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});

interface FailedReply {
  status: number;
  bytes: Buffer;
}
class RefusedReply extends ScriptFailure {
  readonly reply: FailedReply;
  constructor(reply: FailedReply) {
    super(failure('http_error', { http_status: reply.status }));
    this.reply = reply;
  }
}
type CredentialRef = string | { scheme: string; name: string };
const secrets = new Set<string>();
function failed_reply_excerpt(bytes: Buffer): string {
  let text = bytes.toString('utf8');
  const forms = [...secrets].flatMap((secret) =>
    secret ? [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)] : [],
  );
  // Redact the longest forms first, so a value that contains another leaves no remainder.
  for (const form of forms.sort((a, b) => b.length - a.length))
    text = text.replaceAll(form, '[redacted]');
  return text.slice(0, FAILED_REPLY_EXCERPT_CHARACTERS);
}

export default function chart_helpers({ context, limits, call, freeze }: ChildKit): ChildHelpers {
  let requests = 0;
  let activeRequests = 0;
  let responseBytes = 0;
  let failedReply: FailedReply | undefined;
  async function credential(credential_ref: CredentialRef): Promise<Record<string, unknown>> {
    const reference =
      typeof credential_ref === 'string'
        ? { scheme: 'local', name: credential_ref }
        : credential_ref;
    const secret = (await call('credential', { reference })) as Record<string, unknown>;
    const { kind: _kind, header_name: _header_name, fields, ...values } = secret;
    for (const value of Object.values({ ...values, ...(fields as object | undefined) }))
      if (typeof value === 'string') secrets.add(value);
    return secret;
  }
  const helpers = {
    context,
    agent_activity: (query: unknown) => call('agent_activity', { query }),
    async service(account: string, tool: string | null, input: Record<string, unknown> = {}) {
      failedReply = undefined;
      return await call('service', { account, tool, input });
    },
    latest: (measure_id: string) => call('latest', { measure_id }),
    async credential_fields(credential_ref: CredentialRef) {
      const secret = await credential(credential_ref);
      if (secret.kind !== 'fields') throw new ScriptFailure(failure('credential_unavailable'));
      return freeze({ ...(secret.fields as Record<string, string>) });
    },
    record: (
      measure_id: string,
      date: string,
      value: number | bigint | null,
      options: Record<string, unknown> = {},
    ) =>
      call('record', {
        measure_id,
        date,
        value,
        unavailable_reason: null,
        query_start_at: null,
        query_end_at: null,
        limitation: null,
        ...options,
      }),
    record_dataset: (
      dataset_id: string,
      date: string,
      rows: unknown[],
      options: Record<string, unknown>,
    ) =>
      call('record_dataset', {
        dataset_id,
        date,
        rows,
        query_start_at: null,
        labels: {},
        unavailable_reason: null,
        limitation: null,
        ...options,
      }),
    async request(
      url: string,
      options: {
        credential_ref?: CredentialRef;
        method?: string;
        json_body?: unknown;
        headers?: Record<string, string>;
      } = {},
    ) {
      activeRequests++;
      try {
        const headers = new Headers(options.headers);
        const public_headers = new Set(['accept', 'content-type']);
        const credential_headers =
          options.credential_ref !== undefined ||
          [...headers.keys()].some((name) => !public_headers.has(name));
        if (options.credential_ref !== undefined) {
          const secret = (await credential(options.credential_ref)) as {
            kind: string;
            token?: string;
            username?: string;
            password?: string;
            header_name?: string;
            value?: string;
          };
          if (secret.kind === 'bearer') headers.set('Authorization', `Bearer ${secret.token}`);
          else if (secret.kind === 'basic')
            headers.set(
              'Authorization',
              `Basic ${Buffer.from(`${secret.username}:${secret.password}`).toString('base64')}`,
            );
          else if (secret.kind === 'header') headers.set(secret.header_name!, secret.value!);
          else throw new ScriptFailure(failure('credential_unavailable'));
        }
        // A short value such as an API version is no secret, and would blank out the reply text.
        for (const [name, value] of headers)
          if (name === 'authorization' || (!public_headers.has(name) && value.length >= 8))
            secrets.add(value).add(value.replace(/^(bearer|basic|token)\s+/i, ''));
        requests++;
        failedReply = undefined;
        let response: Response;
        const controller = new AbortController();
        // HTTPX bounds idle network operations, rather than the entire response.
        const network_read = async <T>(read: () => Promise<T>): Promise<T> => {
          const timer = setTimeout(() => controller.abort(), limits.wall_seconds * 1000);
          try {
            return await read();
          } finally {
            clearTimeout(timer);
          }
        };
        try {
          if (options.json_body !== undefined) headers.set('Content-Type', 'application/json');
          let destination = new URL(url);
          let method = (options.method ?? 'GET').toUpperCase();
          let body =
            options.json_body === undefined ? undefined : stringify_runtime_json(options.json_body);
          for (let redirects = 0; ; redirects++) {
            response = await network_read(() =>
              fetch(destination, {
                method,
                headers,
                body,
                redirect: 'manual',
                signal: controller.signal,
              }),
            );
            const location = response.headers.get('location');
            if (![301, 302, 303, 307, 308].includes(response.status) || location === null) break;
            await response.body?.cancel();
            if (redirects === 20) throw new Error('Too many redirects');
            const next = new URL(location, destination);
            if (next.origin !== destination.origin && credential_headers) {
              throw new ScriptFailure(
                failure('transport_failure'),
                `Credential redirect refused for origin ${next.origin}`,
              );
            }
            if (
              (response.status === 303 && method !== 'HEAD') ||
              (response.status === 302 && method !== 'HEAD') ||
              (response.status === 301 && method === 'POST')
            ) {
              method = 'GET';
              body = undefined;
              headers.delete('content-length');
              headers.delete('transfer-encoding');
            }
            headers.delete('cookie');
            headers.delete('host');
            destination = next;
          }
        } catch (error) {
          controller.abort();
          if (error instanceof ScriptFailure) throw error;
          throw new ScriptFailure(failure('transport_failure'));
        }
        const chunks: Uint8Array[] = [];
        const reader = response.body?.getReader();
        try {
          if (reader)
            for (;;) {
              const { value: chunk, done } = await network_read(() => reader.read());
              if (done) break;
              responseBytes += chunk.byteLength;
              if (responseBytes > limits.response_bytes) {
                throw new ScriptFailure(failure('budget_exhausted', { budget: 'response_bytes' }));
              }
              chunks.push(chunk);
            }
        } catch (error) {
          if (error instanceof ScriptFailure) throw error;
          throw new ScriptFailure(failure('transport_failure'));
        } finally {
          controller.abort();
          await reader?.cancel().catch(() => {});
          reader?.releaseLock();
        }
        const bytes = Buffer.concat(chunks);
        const succeeded = response.status >= 200 && response.status < 300;
        const reply = succeeded ? undefined : { status: response.status, bytes };
        failedReply = reply;
        return {
          status: response.status,
          headers: Object.fromEntries(response.headers.entries()),
          raise_for_status() {
            if (!reply) return;
            throw new RefusedReply(reply);
          },
          async bytes() {
            return Buffer.from(bytes);
          },
          async text() {
            return bytes.toString('utf8');
          },
          async json() {
            try {
              return parse_runtime_json(bytes.toString('utf8'));
            } catch {
              throw new ScriptFailure(failure('invalid_json'));
            }
          },
        };
      } finally {
        activeRequests--;
      }
    },
  };
  return {
    helpers,
    busy: () => activeRequests > 0,
    explain(error, detail) {
      const reply = (error instanceof RefusedReply && error.reply) || failedReply;
      if (!reply) return;
      detail.http_status = reply.status;
      detail.response_body = failed_reply_excerpt(reply.bytes);
    },
    used: () => ({ request_count: requests, response_bytes: responseBytes }),
  };
}
