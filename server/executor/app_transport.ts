import { bothNames } from '../shared/renamedHeaders.ts';
import { accounts_on_machine } from '../agent_accounts/index.ts';
import { built_in_driver_of } from '../drivers/built_in_manifests.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { workspace_from_wire, workspace_to_wire } from './workspace_wire.ts';
import {
  ATTACHMENT_RUN_HEADER,
  ATTACHMENT_CHILD_HEADER,
  EXECUTOR_MESSAGE_ATTACHMENT_PATH,
} from '../message_delivery/attachment_transport.ts';
import { receive_message_attachment } from '../message_delivery/message_attachments.ts';
import { reply_over_http } from '../github/relay/home.ts';
import type { HomeGitHubAccess } from '../github/access.ts';
import {
  COMMIT_AUTHOR_PATH,
  GITHUB_RELAY_PATH,
  GITHUB_REQUEST_HEADER,
  read_request,
} from '../github/relay/contracts.ts';
import { CONNECTION_COPY_PATH, SERVICE_CALL_PATH } from './service_calls.ts';
import type { ConnectionCopyInbox } from '../connections/copy_inbox.ts';
import type { ConnectionCopySecretPayload } from '../connections/found_contracts.ts';
import { skill_downloads } from './skill_transfers.ts';
import { CONNECTIONS_COPY_PATH, DONE_ALONE_PATH } from '../connections/configuration.ts';
import type { ConnectionCopies } from '../connections/copies.ts';
import type { DoneAlone } from '../connections/replica/contracts.ts';
import type { AttachmentUploadService } from '../conversation/attachment_uploads/service.ts';
/** Machine credentials select an executor owner before work-incarnation admission. */
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { Readable } from 'node:stream';
import type { PreparedPreviewRoutes } from '../previews/routes.ts';
import type { PreviewMachine } from '../previews/remote.ts';
import { PreviewError } from '../previews/contracts.ts';
import { read_server_location } from '../server_link/data.ts';
import { SERVER_ID_HEADER, MOVE_NUMBER_HEADER } from '../server_link/contracts.ts';
import type { Config } from '../core/config.ts';
import type { Database } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
import { NOT_TAKEN, NotTaken } from '../core/http/not_taken.ts';
import { sendFile } from '../core/http/static.ts';
import { trusted_ingress_login } from '../core/http/middleware.ts';
import { machine_code_connection } from '../core/http/machine_code_connection.ts';
import { is_os_error } from '../core/system_errors.ts';
import { integer_text, decimal_digit } from '../core/python_integer.ts';
import { strip_unicode_space } from '../core/whitespace.ts';

import { UpdateConflict } from '../environments/updates/attempts.ts';
import {
  authenticate_executor,
  verify_enrolled_executor,
} from '../machines/executor_credentials.ts';
import type { HomeExecutorRegistry } from './registry.ts';
import {
  decode_bounded,
  decode_json,
  encode_bounded,
  ExecutorValidationError,
} from './protocol.ts';
import type { WireInput, WireRootName, WireTypes } from './protocol.ts';
import type { InputFile } from './contracts.ts';
import {
  FILE_TRANSFER_STALL_SECONDS,
  TICKET_FILE_LIST_SIGN_SECONDS,
  TRANSFER_CHUNK_BYTES,
  MAX_ENVELOPE_BYTES,
  MAX_WORKSPACE_STATES_BYTES,
  MAX_COMMAND_OUTCOME_REPORT_BYTES,
  MAX_ITEM_BATCH_BYTES,
  MAX_MAILBOX_POLL_BYTES,
  MAX_MACHINE_UPDATE_RESPONSE_BYTES,
} from './configuration.ts';

const EXECUTOR_ID = 'x-regular-staff-executor-id';
const INCARNATION = 'x-regular-staff-executor-incarnation';
const PROTOCOL = 'x-regular-staff-executor-protocol';
const CREDENTIAL = 'x-regular-staff-executor-credential';
const PLATFORM = 'x-regular-staff-executor-platform';
const DESCRIPTION = 'x-regular-staff-file-upload';
const SINGLETON = new Set([
  'tailscale-user-login',
  'origin',
  EXECUTOR_ID,
  INCARNATION,
  PROTOCOL,
  CREDENTIAL,
]);
import { validate_identity } from '../execution_identity.ts';
import type { AgentSignIns } from '../agent_sign_ins/index.ts';
import { AGENT_SIGN_IN_PATH, SIGN_IN_NEEDED_CODE } from '../agent_sign_ins/contracts.ts';
import type { SavedKeys } from '../connections/keys/index.ts';
import { home_machine_id } from '../machines/home.ts';
import { MACHINE_REMOVED_CODE } from '../machines/contracts.ts';
import { record_kept_work } from '../machines/removal.ts';
import type { HomeUpdateTrial } from '../environments/updates/home_trial.ts';

export interface ExecutorHttpServices {
  readonly trial?: HomeUpdateTrial | null;
  readonly config: Config;
  readonly database: Database;
  readonly saved_keys: SavedKeys;
  readonly agent_sign_ins?: AgentSignIns;
  readonly registry: HomeExecutorRegistry | null;
  readonly previews?: PreparedPreviewRoutes;
  readonly uploads?: AttachmentUploadService;
  readonly github?: Pick<HomeGitHubAccess, 'serve' | 'commit_author'>;
  readonly copies?: Pick<ConnectionCopies, 'take' | 'log_done'>;
  readonly connection_copy_inbox?: ConnectionCopyInbox;
}
function header_map(request: IncomingMessage): Map<string, string[]> {
  const headers = new Map<string, string[]>();
  for (let i = 0; i < request.rawHeaders.length; i += 2) {
    const name = request.rawHeaders[i]!.toLowerCase();
    headers.set(name, [...(headers.get(name) ?? []), request.rawHeaders[i + 1]!]);
  }
  return headers;
}
/**
 * Credentials bind this claim to a destination after trusted ingress admission. Trusted
 * ingress is the Tailscale login, or a machine link in its place. The link of another computer
 * accepts only the machine of that computer.
 */
export function executor_ingress_claim(raw: IncomingMessage, trusted_login: string | null): string {
  const headers = header_map(raw);
  const link = machine_code_connection(raw.socket);
  if (link !== null) {
    if (headers.has('tailscale-user-login'))
      throw new ExecutorValidationError('a machine link does not accept a Tailscale login');
  } else if (!trusted_login)
    throw new ExecutorValidationError('trusted executor ingress is required');
  for (const [name, values] of headers)
    if (SINGLETON.has(name) && values.length !== 1)
      throw new ExecutorValidationError('duplicate executor security header is not allowed');
  if (headers.has('origin'))
    throw new ExecutorValidationError('browser origin is not allowed on executor routes');
  const claimed_id = headers.get(EXECUTOR_ID)?.[0];
  if (!claimed_id || claimed_id.length > 128)
    throw new ExecutorValidationError('executor identity is required');
  if (link !== null && link !== 'home computer' && link.machine_id !== claimed_id)
    throw new ExecutorValidationError('this link belongs to another machine');
  return claimed_id;
}
function authenticated_machine(
  raw: IncomingMessage,
  trusted_login: string | null,
  services: Pick<ExecutorHttpServices, 'config' | 'database'>,
  also_removed = false,
): string {
  let claimed_id: string;
  try {
    claimed_id = executor_ingress_claim(raw, trusted_login);
  } catch (error) {
    if (!(error instanceof ExecutorValidationError)) throw error;
    throw new PlannerError('agent_forbidden', error.message);
  }
  const headers = header_map(raw);
  return authenticate_executor(
    services.database,
    claimed_id,
    headers.get(CREDENTIAL)?.[0] ?? null,
    headers.get(PLATFORM)?.[0] ?? null,
    also_removed,
  );
}
/** The update routes' admission: the machine credential, without a work incarnation. */
export function authenticate_machine_request(
  request: FastifyRequest,
  services: Pick<ExecutorHttpServices, 'config' | 'database'>,
): string {
  try {
    return authenticated_machine(
      request.raw,
      (request as FastifyRequest & { trustedLogin?: string }).trustedLogin ?? null,
      services,
    );
  } catch (error) {
    if (!(error instanceof PlannerError) || error.code === MACHINE_REMOVED_CODE) throw error;
    throw new HttpError(403, error.message);
  }
}
class BodyTooLarge extends PlannerError {
  constructor() {
    super('validation', 'executor request body exceeds its size limit');
  }
}
function error_reply(reply: FastifyReply, error: PlannerError): FastifyReply {
  if (error instanceof NotTaken) reply.headers(NOT_TAKEN);
  const status =
    error instanceof BodyTooLarge
      ? 413
      : ((
          {
            executor_version_refused: 409,
            executor_incarnation_not_current: 409,
            agent_forbidden: 403,
            not_found: 404,
            machine_removed: 410,
            retry_later: 503,
            [SIGN_IN_NEEDED_CODE]: 409,
          } as Record<string, number>
        )[error.code] ?? 400);
  if (status >= 500)
    console.error(
      `HTTP ${status}`,
      reply.request.method,
      reply.request.url,
      error,
      ...(error.cause === undefined ? [] : ['cause:', error.cause]),
    );
  return reply.code(status).send(error.toPayload());
}
function typed_reply<K extends WireRootName>(
  reply: FastifyReply,
  value: WireInput<K>,
  root: K,
  limit = MAX_ENVELOPE_BYTES,
  status = 200,
): FastifyReply {
  return reply
    .code(status)
    .type('application/json')
    .send(Buffer.from(encode_bounded(value, root, { limit })));
}
function source(request: FastifyRequest): Readable {
  return request.body instanceof Readable ? request.body : request.raw;
}
async function body(request: FastifyRequest, limit: number): Promise<Buffer> {
  const input = source(request),
    chunks: Buffer[] = [];
  let size = 0;
  for await (const part of input.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.from(part as Uint8Array);
    size += chunk.length;
    if (size > limit) {
      input.resume();
      throw new BodyTooLarge();
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function decode<K extends WireRootName>(bytes: Uint8Array, root: K, limit: number): WireTypes[K] {
  try {
    return decode_bounded(bytes, root, { limit });
  } catch (error) {
    if (!(error instanceof ExecutorValidationError)) throw error;
    // The executor's own log was the only record of this refusal. The home keeps it too.
    console.warn(`Refused a malformed ${root} from an executor: ${error.message}`);
    throw new PlannerError('validation', `malformed executor request: ${error.message}`);
  }
}
function description(text: string): Buffer {
  if (/[^\x00-\x7f]/u.test(text))
    throw new PlannerError('validation', 'invalid upload description');
  const bytes = text.replaceAll('-', '+').replaceAll('_', '/');
  const cleaned = bytes.replace(/[^A-Za-z0-9+/=]/g, '');
  // Python's permissive decoder ignores nonalphabet bytes, but rejects a lone final sextet.
  const prefix = cleaned.split('=')[0]!;
  if (prefix.length % 4 === 1) throw new PlannerError('validation', 'invalid upload description');
  return Buffer.from(bytes + '='.repeat(((-text.length % 4) + 4) % 4), 'base64');
}
function poll_parameters(request: FastifyRequest): {
  after: WireTypes['FileManifest']['byte_count'];
  wait: number;
} {
  const params = new URL(request.url, 'http://executor').searchParams;
  const after = params.getAll('after').at(-1) ?? '';
  const raw_wait = params.getAll('wait').at(-1) ?? '0';
  const cursor = /[\u001c-\u001f]/u.test(after) ? null : integer_text(after);
  const text = strip_unicode_space(raw_wait).replace(/\p{Decimal_Number}/gu, decimal_digit);
  const grammar =
    /^[+-]?(?:(?:[0-9](?:_?[0-9])*)?(?:\.(?:[0-9](?:_?[0-9])*)?)?|[0-9](?:_?[0-9])*)(?:[eE][+-]?[0-9](?:_?[0-9])*)?$/;
  const numeric = text.replaceAll('_', '');
  let wait: number;
  if (/^[+-]?(?:inf(?:inity)?|nan)$/i.test(numeric))
    wait = /nan/i.test(numeric) ? NaN : numeric.startsWith('-') ? -Infinity : Infinity;
  else if (text === '' || !/[0-9]/.test(text) || !grammar.test(text))
    throw new PlannerError('validation', 'invalid poll parameters');
  else wait = Number(numeric);
  if (cursor === null || !Number.isSafeInteger(Number(cursor)))
    throw new PlannerError('validation', 'invalid poll parameters');
  return { after: Number(cursor), wait };
}
async function send_chunk(response: ServerResponse, chunk: Uint8Array | null): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(
      () => finish(new Error('Executor input transfer stopped moving.')),
      FILE_TRANSFER_STALL_SECONDS * 1000,
    );
    const finish = (error?: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      response.off('close', closed);
      response.off('error', failed);
      if (error) reject(error);
      else resolve();
    };
    const closed = () => finish(new Error('Executor input response disconnected.'));
    const failed = (error: Error) => finish(error);
    response.once('close', closed);
    response.once('error', failed);
    if (response.destroyed) return closed();
    try {
      if (chunk === null) response.end(() => finish());
      else response.write(chunk, (error) => finish(error));
    } catch (error) {
      finish(error instanceof Error ? error : new Error(String(error)));
    }
  });
}
/** A streamed answer keeps the reply's own headers. A machine refuses one without the server's
 * identity. */
function open_stream(reply: FastifyReply, headers: Record<string, string>): ServerResponse {
  const response = reply.raw;
  for (const [name, value] of Object.entries(reply.getHeaders()))
    if (value !== undefined) response.setHeader(name, value);
  response.writeHead(200, headers);
  return response;
}
/** A list that breaks off is never complete at the machine. */
async function file_list_response(
  reply: FastifyReply,
  files: AsyncIterable<WireInput<'TicketFileListLine'>> | Iterable<WireInput<'TicketFileListLine'>>,
): Promise<FastifyReply> {
  reply.hijack();
  const line = (value: WireInput<'TicketFileListLine'>) =>
    Buffer.concat([encode_bounded(value, 'TicketFileListLine'), Buffer.from('\n')]);
  let sign: ReturnType<typeof setInterval> | undefined;
  try {
    const response = open_stream(reply, { 'content-type': 'application/x-ndjson' });
    sign = setInterval(() => {
      if (!response.destroyed) response.write(line({}));
    }, TICKET_FILE_LIST_SIGN_SECONDS * 1000);
    for await (const file of files) await send_chunk(response, line(file));
    clearInterval(sign);
    await send_chunk(response, null);
  } catch (error) {
    reply.raw.destroy(error instanceof Error ? error : new Error(String(error)));
  } finally {
    clearInterval(sign);
  }
  return reply;
}
async function input_response(reply: FastifyReply, file: InputFile): Promise<void> {
  reply.hijack();
  const response = reply.raw;
  try {
    open_stream(
      reply,
      bothNames({
        'content-type': 'application/octet-stream',
        'content-length': String(file.byte_count),
        'x-regular-staff-file-sha256': file.sha256,
      }),
    );
    for await (const chunk of file.chunks)
      for (let offset = 0; offset < chunk.length; offset += TRANSFER_CHUNK_BYTES)
        await send_chunk(response, chunk.subarray(offset, offset + TRANSFER_CHUNK_BYTES));
    await send_chunk(response, null);
  } catch (error) {
    response.destroy(error instanceof Error ? error : new Error(String(error)));
  } finally {
    await file.close();
  }
}
function update_failure(error: unknown): never {
  if (
    error instanceof UpdateConflict ||
    error instanceof ExecutorValidationError ||
    is_os_error(error)
  )
    throw new HttpError(409, (error as Error).message);
  throw error;
}
/** No ordinary actor route can bypass the dedicated ingress admission below. */
export function create_executor_routes(services: ExecutorHttpServices): FastifyPluginAsync {
  return async (app) => {
    const parts = skill_downloads(services.database, services.registry?.db_path);
    app.addHook('onClose', () => parts.stop());
    app.addHook('onRequest', async (request, reply) => {
      if (
        services.trial?.active &&
        (request.routeOptions.url !== '/api/executor/lease' ||
          machine_code_connection(request.raw.socket) !== 'home computer')
      ) {
        return reply
          .code(503)
          .headers(NOT_TAKEN)
          .send({ detail: 'The home update has not admitted machine work yet.' });
      }
    });
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', (_request, payload, done) => done(null, payload));
    const authenticate = (request: FastifyRequest) =>
      authenticated_machine(
        request.raw,
        (request as FastifyRequest & { trustedLogin?: string }).trustedLogin ?? null,
        services,
      );
    const endpoint_for = async (request: FastifyRequest) => {
      const machine_id = authenticate(request);
      if (services.registry === null) throw new NotTaken('executor endpoint unavailable');
      return services.registry.ensure(machine_id);
    };
    const current_for = async (request: FastifyRequest) => {
      const endpoint = await endpoint_for(request);
      return {
        endpoint,
        identity: endpoint.require_current({
          incarnation_header: (request.headers[INCARNATION] as string) ?? null,
          protocol_header: (request.headers[PROTOCOL] as string) ?? null,
        }),
      };
    };
    const updates_for = async (request: FastifyRequest) => {
      let machine_id: string;
      try {
        machine_id = authenticate(request);
      } catch (error) {
        if (!(error instanceof PlannerError) || error.code === MACHINE_REMOVED_CODE) throw error;
        throw new HttpError(403, error.message);
      }
      if (services.registry === null) throw new NotTaken('executor endpoint unavailable');
      const endpoint = await services.registry.ensure(machine_id);
      endpoint.record_contact();
      const updates = services.registry.update_service_for(machine_id);
      if (!updates) throw new HttpError(503, 'Machine update service unavailable');
      return { endpoint, updates };
    };
    const work =
      (handler: (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>) =>
      async (request: FastifyRequest, reply: FastifyReply) => {
        try {
          return await handler(request, reply);
        } catch (error) {
          if (error instanceof PlannerError) return error_reply(reply, error);
          throw error;
        }
      };
    // A notice carries no models or commands. Fetch the authoritative card on the same relay.
    app.post(
      '/api/executor/backends/:backend_key/changed',
      work(async (request, reply) => {
        const { endpoint } = await current_for(request);
        const key = parse_backend_instance_id(
          (request.params as { backend_key: string }).backend_key,
        );
        if (!built_in_driver_of(key)) throw new HttpError(404, 'Unknown backend.');
        const accounts = services.database.read((sql) =>
          accounts_on_machine(sql, endpoint.catalog.machine_id, key),
        );
        for (const account_id of accounts)
          void endpoint.catalog
            .snapshot(key, { refresh: true, after_change: true, account_id })
            .catch(() => console.warn('Could not read the changed backend', key));
        return reply.code(202).send({});
      }),
    );
    app.get<{ Params: { secret_id: string } }>(
      '/api/executor/backend-secrets/:secret_id',
      work(async (request, reply) => {
        const { endpoint } = await current_for(request);
        const { secret_id } = request.params as { secret_id: string };
        return reply.header('Cache-Control', 'no-store').send({
          return_url: endpoint.backend_controls.take_secret(secret_id),
        });
      }),
    );
    app.get<{ Params: { backend_key: string } }>(
      `${AGENT_SIGN_IN_PATH}/:backend_key`,
      work(async (request, reply) => {
        const { endpoint } = await current_for(request);
        if (services.agent_sign_ins === undefined)
          throw new PlannerError('retry_later', 'The sign-ins of the home are not ready.');
        const { backend_key } = request.params as { backend_key: string };
        const material = await services.agent_sign_ins.material(backend_key, endpoint.machine_id);
        return reply.header('Cache-Control', 'no-store').send(material);
      }),
    );
    /* A removed machine sends the work that it kept. Everything else of it is refused. */
    app.post(
      '/api/executor/kept-work',
      work(async (request, reply) => {
        const login = (request as FastifyRequest & { trustedLogin?: string }).trustedLogin ?? null;
        const machine_id = authenticated_machine(request.raw, login, services, true);
        const bytes = await body(request, MAX_ENVELOPE_BYTES);
        const kept = decode(bytes, 'KeptWork', MAX_ENVELOPE_BYTES);
        services.database.write((tx) => record_kept_work(tx, machine_id, kept));
        return reply.code(204).send();
      }),
    );
    app.post(
      '/api/executor/lease',
      work(async (request, reply) => {
        const trial = services.trial;
        if (trial?.active) {
          const trustedLogin = (request as FastifyRequest & { trustedLogin?: string }).trustedLogin;
          const machine = executor_ingress_claim(request.raw, trustedLogin ?? null);
          const credential = header_map(request.raw).get(CREDENTIAL)?.[0];
          if (!credential) throw new PlannerError('agent_forbidden', 'Machine credential required');
          const home = services.database.read((sql) => {
            verify_enrolled_executor(sql, machine, credential);
            return home_machine_id(sql);
          });
          const lease = decode(
            await body(request, MAX_ENVELOPE_BYTES),
            'LeaseRequest',
            MAX_ENVELOPE_BYTES,
          );
          validate_identity(lease.identity);
          const incarnation = lease.identity.executor_incarnation;
          if (machine === home && machine_code_connection(request.raw.socket) === 'home computer') {
            trial.observed(incarnation);
            reply.raw.once('finish', () => trial.replied(incarnation));
          }
          return typed_reply(
            reply,
            {
              error: { code: 'retry_later', message: 'Home update in progress' },
              refusal: null,
              update: null,
            },
            'LeaseRefused',
            MAX_ENVELOPE_BYTES,
            409,
          );
        }
        const endpoint = await endpoint_for(request);
        endpoint.record_contact();
        const response = await endpoint.lease(
          decode(await body(request, MAX_ENVELOPE_BYTES), 'LeaseRequest', MAX_ENVELOPE_BYTES),
        );
        return 'error' in response
          ? typed_reply(reply, response, 'LeaseRefused', MAX_ENVELOPE_BYTES, 409)
          : typed_reply(reply, response, 'LeaseReply');
      }),
    );
    app.get(
      '/api/executor/skills/:key/:offset',
      work(async (request, reply) => {
        const { endpoint } = await current_for(request);
        const { key, offset } = request.params as { key: string; offset: string };
        const data = await parts.read(endpoint.machine_id, key, Number(offset));
        return reply
          .header('Cache-Control', 'no-store')
          .type('application/octet-stream')
          .send(data);
      }),
    );
    app.put(
      '/api/executor/skills/:id/:offset',
      work(async (request, reply) => {
        const { endpoint } = await current_for(request);
        const { id, offset } = request.params as { id: string; offset: string };
        services.registry!.accept_skill_part(
          endpoint.machine_id,
          id,
          Number(offset),
          await body(request, MAX_ENVELOPE_BYTES),
        );
        return reply.code(204).send();
      }),
    );
    app.get(
      '/api/executor/commands',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request),
          { after, wait } = poll_parameters(request);
        const cancellation = new AbortController();
        const disconnected = () => cancellation.abort();
        reply.raw.once('close', disconnected);
        if (reply.raw.destroyed) disconnected();
        try {
          return typed_reply(
            reply,
            await endpoint.poll(identity, after, wait, {
              signal: cancellation.signal,
              local: machine_code_connection(request.raw.socket) === 'home computer',
            }),
            'MailboxPollReply',
            MAX_MAILBOX_POLL_BYTES,
          );
        } catch (error) {
          // The machine left while it waited, as each computer does that goes to sleep.
          if (cancellation.signal.aborted && (error as Error).name === 'AbortError')
            return reply.code(400).send();
          throw error;
        } finally {
          reply.raw.off('close', disconnected);
        }
      }),
    );
    app.post(
      '/api/executor/workspaces/states',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request);
        const query = decode(
          await body(request, MAX_WORKSPACE_STATES_BYTES),
          'WorkspaceStatesRequest',
          MAX_WORKSPACE_STATES_BYTES,
        );
        const result = await endpoint.workspace_states(identity, query);
        return typed_reply(
          reply,
          { ...result, states: result.states.map(workspace_to_wire) },
          'WorkspaceStatesReply',
          MAX_WORKSPACE_STATES_BYTES,
        );
      }),
    );
    app.post(
      '/api/executor/workspaces/register',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request);
        const registration = decode(
          await body(request, MAX_ENVELOPE_BYTES),
          'WorkspaceRegistrationRequest',
          MAX_ENVELOPE_BYTES,
        );
        await endpoint.register_workspace(identity, registration);
        return reply.code(204).send();
      }),
    );
    app.post(
      '/api/executor/workspaces/setup',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request);
        const report = decode(
          await body(request, MAX_ENVELOPE_BYTES),
          'WorkerSetupReport',
          MAX_ENVELOPE_BYTES,
        );
        await endpoint.report_worker_setup(identity, report);
        return reply.code(204).send();
      }),
    );
    app.post(
      '/api/executor/workspaces/retire',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request);
        const retirement = decode(
          await body(request, MAX_ENVELOPE_BYTES),
          'WorkspaceRetirementRequest',
          MAX_ENVELOPE_BYTES,
        );
        // Previous machine builds still send replay. Both requests now read current eligibility.
        return typed_reply(
          reply,
          await endpoint.retire_workspace(
            identity,
            workspace_from_wire(retirement.state),
            retirement.workspace,
          ),
          'WorkspaceRetirementReply',
        );
      }),
    );
    app.post(
      '/api/executor/commands/outcomes',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request);
        return typed_reply(
          reply,
          await endpoint.record_outcomes(
            identity,
            decode(
              await body(request, MAX_COMMAND_OUTCOME_REPORT_BYTES),
              'CommandOutcomeReport',
              MAX_COMMAND_OUTCOME_REPORT_BYTES,
            ),
          ),
          'CommandOutcomeReply',
        );
      }),
    );
    app.post(
      '/api/executor/conversations/:conversation_id/items',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request),
          { conversation_id } = request.params as { conversation_id: string };
        return typed_reply(
          reply,
          await endpoint.accept_items(
            identity,
            conversation_id,
            decode(await body(request, MAX_ITEM_BATCH_BYTES), 'ItemBatch', MAX_ITEM_BATCH_BYTES),
          ),
          'ItemBatchReply',
          MAX_ITEM_BATCH_BYTES,
        );
      }),
    );
    if (services.uploads !== undefined) {
      const uploads = services.uploads;
      app.put(
        EXECUTOR_MESSAGE_ATTACHMENT_PATH,
        work(async (request, reply) => {
          const { endpoint, identity } = await current_for(request);
          const run = request.headers[ATTACHMENT_RUN_HEADER];
          const sender = () => {
            if (run === undefined)
              return endpoint.attachment_sender(
                identity,
                decode(
                  description(String(request.headers[ATTACHMENT_CHILD_HEADER] ?? '')),
                  'ChildReference',
                  MAX_ENVELOPE_BYTES,
                ),
              );
            const { ticket_id, attempt_id } = decode(
              description(String(run)),
              'JsonObject',
              MAX_ENVELOPE_BYTES,
            );
            if (typeof ticket_id !== 'string' || typeof attempt_id !== 'string')
              throw new ExecutorValidationError('Invalid command run.');
            return endpoint.caller(identity, {
              child: null,
              command_run: { ticket_id, attempt_id },
            })!;
          };
          try {
            return await receive_message_attachment(
              uploads,
              sender(),
              request.query,
              request.headers['content-length'],
              source(request),
            );
          } catch (error) {
            if (request.raw.aborted) return reply.code(400).send();
            throw error;
          }
        }),
      );
    }
    app.put(
      '/api/executor/ticket-files/:sha256',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request),
          { sha256 } = request.params as { sha256: string };
        if (request.headers['content-encoding'] || !/^[0-9a-f]{64}$/.test(sha256))
          throw new PlannerError('validation', 'an upload is raw bytes named by digest');
        const manifest = decode(
          description(String(request.headers[DESCRIPTION] ?? '')),
          'FileManifest',
          MAX_ENVELOPE_BYTES,
        );
        const length = request.headers['content-length'];
        const count = typeof length === 'string' && /^[0-9]+$/.test(length) ? Number(length) : null;
        try {
          await endpoint.save_ticket_file(identity, sha256, manifest, count, source(request));
        } catch (error) {
          if (request.raw.aborted) return reply.code(400).send();
          throw error;
        }
        return reply.code(204).send();
      }),
    );
    app.delete(
      '/api/executor/ticket-files/:sha256',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request);
        await endpoint.remove_ticket_file(
          identity,
          decode(
            description(String(request.headers[DESCRIPTION] ?? '')),
            'FileManifest',
            MAX_ENVELOPE_BYTES,
          ),
        );
        return reply.code(204).send();
      }),
    );
    // One JSON line for each file. An empty line says that the home still reads a large one.
    app.get(
      '/api/executor/tickets/:ticket_id/files',
      { config: { uncompressed: true } },
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request),
          { ticket_id } = request.params as { ticket_id: string };
        return file_list_response(reply, endpoint.ticket_files(identity, ticket_id));
      }),
    );
    app.get(
      '/api/executor/homes/:owner_id/served-artifacts',
      { config: { uncompressed: true } },
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request),
          { owner_id } = request.params as { owner_id: string };
        return file_list_response(reply, endpoint.manager_files(identity, owner_id));
      }),
    );
    app.get(
      '/api/executor/homes/:owner_id/missing/:list_sha256',
      { config: { uncompressed: true } },
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request),
          { owner_id, list_sha256 } = request.params as { owner_id: string; list_sha256: string };
        const missing = await endpoint.missing_home_files(identity, owner_id, list_sha256);
        return file_list_response(
          reply,
          missing.map((file) => ({ file })),
        );
      }),
    );
    app.post(
      '/api/executor/homes/:owner_id/arrived/:move_id',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request),
          { owner_id, move_id } = request.params as { owner_id: string; move_id: string };
        await endpoint.home_arrived(identity, owner_id, move_id);
        return reply.code(204).send();
      }),
    );
    app.post(
      '/api/executor/tickets/:ticket_id/files/arrived',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request);
        await endpoint.ticket_files_arrived(
          identity,
          (request.params as { ticket_id: string }).ticket_id,
        );
        return reply.code(204).send();
      }),
    );
    app.get(
      '/api/executor/ticket-files/:sha256',
      { config: { uncompressed: true } },
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request);
        const manifest = decode(
          description(String(request.headers[DESCRIPTION] ?? '')),
          'FileManifest',
          MAX_ENVELOPE_BYTES,
        );
        await input_response(reply, await endpoint.ticket_file(identity, manifest));
        return reply;
      }),
    );
    app.get(
      '/api/executor/commands/:command_id/files/:stored_file_id',
      { config: { uncompressed: true } },
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request),
          params = request.params as { command_id: string; stored_file_id: string };
        await input_response(
          reply,
          await endpoint.input_file(identity, params.command_id, params.stored_file_id),
        );
        return reply;
      }),
    );
    app.post(
      '/api/executor/command-runs/credential',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request);
        const value = await endpoint.command_run_credential(
          identity,
          decode(
            await body(request, MAX_ENVELOPE_BYTES),
            'CommandRunCredentialRead',
            MAX_ENVELOPE_BYTES,
          ),
          services.saved_keys,
        );
        return typed_reply(reply, value, 'CommandRunCredentialValue');
      }),
    );
    if (services.github !== undefined) {
      const github = services.github;
      app.get(
        COMMIT_AUTHOR_PATH,
        work(async (request, reply) => {
          const { endpoint } = await current_for(request);
          return reply.send({ author: await github.commit_author(endpoint.machine_id) });
        }),
      );
      app.post(
        GITHUB_RELAY_PATH,
        { config: { uncompressed: true } },
        work(async (request, reply) => {
          const { endpoint, identity } = await current_for(request);
          const wanted = read_request(String(request.headers[GITHUB_REQUEST_HEADER] ?? ''));
          const caller = endpoint.github_caller(identity, wanted);
          reply.hijack();
          try {
            await github.serve(
              caller,
              wanted,
              source(request),
              reply_over_http(reply.raw, reply.getHeaders() as OutgoingHttpHeaders),
            );
          } catch (error) {
            if (error instanceof NotTaken && !reply.raw.headersSent) {
              const { code, message } = error;
              reply.raw.writeHead(503, { ...NOT_TAKEN, 'content-type': 'application/json' });
              reply.raw.end(JSON.stringify({ error: { code, message } }));
              return reply;
            }
            // The machine has no answer yet, or only a part of one, so only a break is honest.
            if (!reply.raw.destroyed) console.warn('A GitHub request broke off:', String(error));
            reply.raw.destroy();
          }
          return reply;
        }),
      );
    }
    app.post(
      '/api/executor/reads',
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request);
        const value = await endpoint.read(
          identity,
          decode(await body(request, MAX_ENVELOPE_BYTES), 'LiveReadRequest', MAX_ENVELOPE_BYTES),
        );
        return reply.type('application/json').send(JSON.stringify(value));
      }),
    );
    if (services.copies !== undefined) {
      const copies = services.copies;
      app.get(
        CONNECTIONS_COPY_PATH,
        work(async (request, reply) => {
          const { endpoint } = await current_for(request);
          return reply.header('Cache-Control', 'no-store').send(copies.take(endpoint.machine_id));
        }),
      );
      app.post(
        DONE_ALONE_PATH,
        work(async (request, reply) => {
          const { endpoint } = await current_for(request);
          const { done } = decode(
            await body(request, MAX_ENVELOPE_BYTES),
            'JsonObject',
            MAX_ENVELOPE_BYTES,
          );
          copies.log_done(endpoint.machine_id, done as unknown as DoneAlone[]);
          return reply.code(204).send();
        }),
      );
    }
    app.post(
      SERVICE_CALL_PATH,
      work(async (request, reply) => {
        const { endpoint, identity } = await current_for(request);
        const value = await endpoint.service_call(
          identity,
          decode(await body(request, MAX_ENVELOPE_BYTES), 'ServiceCall', MAX_ENVELOPE_BYTES),
        );
        return reply.type('application/json').send(JSON.stringify(value));
      }),
    );
    app.post(
      CONNECTION_COPY_PATH,
      work(async (request, reply) => {
        const { endpoint } = await current_for(request);
        if (!services.connection_copy_inbox) return reply.code(404).send();
        const raw = await body(request, MAX_ENVELOPE_BYTES);
        let parsed: ConnectionCopySecretPayload;
        try {
          parsed = JSON.parse(raw.toString('utf8')) as ConnectionCopySecretPayload;
        } catch {
          return reply.code(400).send();
        }
        const ok =
          parsed &&
          typeof parsed.copy_token === 'string' &&
          typeof parsed.id === 'string' &&
          typeof parsed.revision === 'string' &&
          typeof parsed.endpoint === 'string' &&
          typeof parsed.key_hash === 'string' &&
          typeof parsed.found_hash === 'string' &&
          Array.isArray(parsed.headers) &&
          services.connection_copy_inbox.deliver(endpoint.machine_id, parsed);
        return reply.code(ok ? 204 : 409).send();
      }),
    );
    app.get('/api/executor/update', { config: { uncompressed: true } }, async (request, reply) => {
      try {
        const { updates } = await updates_for(request);
        return typed_reply(reply, updates.check(), 'MacUpdateCheck');
      } catch (error) {
        update_failure(error);
      }
    });
    const archive = async (request: FastifyRequest, reply: FastifyReply, prefetch: boolean) => {
      try {
        const params = request.params as { request_id: string; archive_sha256: string };
        const { updates } = await updates_for(request);
        const path = await (prefetch
          ? updates.prefetch_archive(params.archive_sha256)
          : updates.archive(params.request_id));
        await sendFile(request, reply, path, { mime: 'application/gzip' });
        return reply;
      } catch (error) {
        update_failure(error);
      }
    };
    app.get(
      '/api/executor/update/:request_id/archive',
      { config: { uncompressed: true } },
      (request, reply) => archive(request, reply, false),
    );
    app.get(
      '/api/executor/update/prefetch/:archive_sha256',
      { config: { uncompressed: true } },
      (request, reply) => archive(request, reply, true),
    );
    const update_body = async (request: FastifyRequest) => {
      try {
        return await body(request, MAX_MACHINE_UPDATE_RESPONSE_BYTES);
      } catch (error) {
        if (error instanceof BodyTooLarge)
          throw new HttpError(413, 'Machine update report exceeds its size limit');
        throw error;
      }
    };
    app.post('/api/executor/update/authorize', async (request, reply) => {
      const { endpoint, updates } = await updates_for(request);
      const bytes = await update_body(request);
      try {
        const authorization = decode_json(bytes, 'MacUpdateAuthorization');
        return reply.send({ remaining_ms: updates.authorize(authorization, endpoint.health()) });
      } catch (error) {
        update_failure(error);
      }
    });
    app.post('/api/executor/update', { config: { uncompressed: true } }, async (request, reply) => {
      const { endpoint, updates } = await updates_for(request);
      const bytes = await update_body(request);
      let report: WireTypes['MacUpdateReport'];
      try {
        report = decode_json(bytes, 'MacUpdateReport');
        // This read and report call share one uninterrupted synchronous continuation.
        updates.report(report, endpoint.health());
      } catch (error) {
        update_failure(error);
      }
      return reply.send({ confirmed: report.phase === 'current' });
    });
    const { previews, registry } = services;
    if (previews)
      install_machine_websocket(app, services, 'previews', (machine, ...upgrade) =>
        previews.remote.upgrade(machine, ...upgrade),
      );
    if (registry)
      install_machine_websocket(app, services, 'channels', ({ machine_id }, ...upgrade) =>
        registry.channels.upgrade(machine_id, ...upgrade),
      );
  };
}
/** A machine opens `/api/executor/<kind>/<id>/connect` after the home named the id to it. */
function install_machine_websocket(
  app: FastifyInstance,
  services: ExecutorHttpServices,
  kind: 'previews' | 'channels',
  accept: (
    machine: PreviewMachine,
    id: string,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) => void,
): void {
  const pattern = new RegExp(`^/api/executor/${kind}/([0-9a-f]{32})/connect$`);
  const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const match = pattern.exec((request.url ?? '').split('?')[0]!);
    if (!match) return;
    const operation = async () => {
      const headers = header_map(request);
      const trusted =
        machine_code_connection(request.socket) === null
          ? trusted_ingress_login(services.config, headers, 'websocket')
          : null;
      const machine_id = authenticated_machine(request, trusted, services);
      const location = services.database.read((sql) => read_server_location(sql)!);
      if (
        location.state !== 'active' ||
        request.headers[SERVER_ID_HEADER] !== location.server_id ||
        request.headers[MOVE_NUMBER_HEADER] !== String(location.move_number)
      )
        throw new Error('Channel server authority is not current');
      if (!services.registry) throw new Error('Executor registry unavailable');
      const endpoint = await services.registry.ensure(machine_id);
      const identity = endpoint.require_current({
        incarnation_header: (request.headers[INCARNATION] as string) ?? null,
        protocol_header: (request.headers[PROTOCOL] as string) ?? null,
      });
      accept(
        {
          machine_id,
          incarnation: identity.executor_incarnation,
          protocol: String(identity.protocol_version),
          require_current: () => endpoint.check_preview_current(identity),
          present: () => endpoint.presence.is_present(),
        },
        match[1]!,
        request,
        socket,
        head,
      );
    };
    void (
      app.request_lifetime
        ? app.request_lifetime.run(`/api/executor/${kind}/:id/connect`, 'upgrade', operation)
        : operation()
    ).catch(() => {
      if (!socket.destroyed)
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    });
  };
  app.server.on('upgrade', upgrade);
  app.addHook('onClose', async () => {
    app.server.off('upgrade', upgrade);
  });
}
