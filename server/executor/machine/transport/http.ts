import { FAILURE_TIMEOUT_SECONDS } from '../../../failure_records/configuration.ts';
import type { WorkspaceStates } from '../../contracts.ts';
import { workspace_from_wire, workspace_to_wire } from '../../workspace_wire.ts';
import type { WorkspaceState } from '../../../ticket_workspaces/contracts.ts';
import {
  ATTACHMENT_RUN_HEADER,
  ATTACHMENT_CHILD_HEADER,
  EXECUTOR_MESSAGE_ATTACHMENT_PATH,
  message_attachment_path,
} from '../../../message_delivery/attachment_transport.ts';
/** Protocol-22 Mac client. Each request retains its loop's independent session owner. */
import { SERVER_LOCATION_PATH } from '../../../server_link/contracts.ts';
import { AGENT_SIGN_IN_PATH } from '../../../agent_sign_ins/contracts.ts';
import type { AgentSignInMaterial } from '../../../agent_sign_ins/contracts.ts';
import type { ServerLinkAdmission } from '../../../server_link/contracts.ts';
import type { AgentAccountFolder, WorkerSetupReport } from '../../wire.generated.ts';
import { CLIENT_IDENTITY_HEADER } from '../../../client_versions/contracts.ts';
import type { ClientIdentity } from '../../../client_versions/contracts.ts';
import type { ExecutorIdentity } from '../../../execution_identity.ts';
import { observe_shutdown } from '../../../conversation/shutdown.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import { read_credential } from '../../credential_file.ts';
import { decode_bounded, encode_bounded, ExecutorValidationError } from '../../protocol.ts';
import type {
  CommandOutcomeReply,
  CommandRunIdentity,
  CommandRunCredentialRead,
  ChildReference,
  ItemBatch,
  KeptWork,
  LeaseRequest,
  LiveReadRequest,
  ServiceCall,
  JsonObject,
  WorkspaceIdentity,
} from '../../wire.generated.ts';
import type { CanonicalReader } from '../storage/journal_contracts.ts';
import * as settings from '../configuration.ts';
import {
  CONNECTIONS_COPY_PATH,
  DONE_ALONE_PATH,
  MAXIMUM_COPY_BYTES,
  SERVICE_CALL_SECONDS,
} from '../../../connections/configuration.ts';
import type { DoneAlone, Replica } from '../../../connections/replica/contracts.ts';
import { CONNECTION_COPY_PATH, SERVICE_CALL_PATH } from '../../service_calls.ts';
import type { ConnectionCopySecretPayload } from '../../../connections/found_contracts.ts';
import { validate_server_address } from '../../../server_link/logic.ts';
import type { Readable } from 'node:stream';
import {
  from_header,
  COMMIT_AUTHOR_PATH,
  GITHUB_ANSWER_HEADER,
  GITHUB_RELAY_PATH,
  GITHUB_REQUEST_HEADER,
  to_header,
} from '../../../github/relay/contracts.ts';
import type { CommitAuthor, RelayAnswer, RelayRequest } from '../../../github/relay/contracts.ts';
import type { MachineHttpOptions, HttpRequest } from './contracts.ts';
import { HttpSessions, read_bounded, read_bounded_json } from './sessions.ts';
import { http_error } from './errors.ts';
export { ExecutorHttpError, failure_name } from './errors.ts';
export const CONNECTORS = {
  lease: settings.MACHINE_LEASE_CONNECTOR,
  poll: settings.MACHINE_POLL_CONNECTOR,
  outcomes: settings.MACHINE_OUTCOME_CONNECTOR,
  items: settings.MACHINE_ITEMS_CONNECTOR,
  downloads: settings.MACHINE_DOWNLOADS_CONNECTOR,
  reads: settings.MACHINE_READS_CONNECTOR,
  services: settings.MACHINE_SERVICES_CONNECTOR,
  failures: settings.MACHINE_FAILURES_CONNECTOR,
  github: settings.MACHINE_GITHUB_CONNECTOR,
};
const AUTHENTICATION_HEADERS = new Set([
  'X-Regular-Staff-Executor-ID',
  'X-Regular-Staff-Executor-Credential',
  'X-Regular-Staff-Executor-Platform',
  CLIENT_IDENTITY_HEADER,
]);
const is_time = (value: unknown): value is number | null =>
  value === null || typeof value === 'number';
export class MachineHttpClient {
  readonly sessions: HttpSessions;
  readonly server_link: ServerLinkAdmission | undefined;
  private readonly initial_server_url: string;
  /** An HTTPS origin, or the local link's socket path. */
  get server_url(): string {
    return this.sessions.address;
  }
  private request_headers: Readonly<Record<string, string>>;
  constructor(
    server_url: string,
    executor_id: string,
    identity: ExecutorIdentity,
    options: MachineHttpOptions = {},
  ) {
    this.server_link = options.server_link;
    this.initial_server_url = validate_server_address(server_url);
    this.request_headers = Object.freeze({
      [CLIENT_IDENTITY_HEADER]: JSON.stringify({
        kind: 'machine',
        failure_records_version: 1,
        device_id: executor_id,
        version: identity.application_revision,
        protocol_version: identity.protocol_version,
        outbox_format: identity.spool_format_version,
      } satisfies ClientIdentity),
      'X-Regular-Staff-Executor-ID': executor_id,
      'X-Regular-Staff-Executor-Incarnation': identity.executor_incarnation,
      'X-Regular-Staff-Executor-Protocol': String(identity.protocol_version),
      'X-Regular-Staff-Executor-Platform': process.platform,
      'Accept-Encoding': 'identity',
    });
    this.sessions = new HttpSessions(this.initial_server_url, CONNECTORS, options);
  }
  get headers(): Readonly<Record<string, string>> {
    return this.request_headers;
  }
  /** The saved key of this machine, once it is read. */
  get machine_credential(): string | null {
    return this.headers['X-Regular-Staff-Executor-Credential'] ?? null;
  }
  authentication_headers(): Readonly<Record<string, string>> {
    return Object.fromEntries(
      Object.entries(this.headers).filter(([name]) => AUTHENTICATION_HEADERS.has(name)),
    );
  }
  /** Every request after this one carries the saved credential of this machine. */
  async use_saved_credential(path: string, staff = false): Promise<void> {
    return this.sessions.own('lease', async (require_open) => {
      const credential = await read_credential(path);
      require_open();
      if (credential === null)
        throw new ExecutorValidationError(
          `This machine has no saved credential. Ask The Boss for a new one, and save it with "${staff ? 'staff' : 'panels'} executor credential --file FILE".`,
        );
      this.request_headers = Object.freeze({
        ...this.headers,
        'X-Regular-Staff-Executor-Credential': credential,
      });
    });
  }
  private json(input: HttpRequest, limit = settings.MAX_ENVELOPE_BYTES) {
    return this.sessions.request(
      input,
      { ...this.headers, ...(input.body ? { 'Content-Type': 'application/json' } : {}) },
      async (response) => ({
        status: response.statusCode!,
        body: await read_bounded(response, limit),
      }),
    );
  }
  /**
   * The large JSON reads ask for gzip: the command poll (a start carries the skill text), the
   * CLI reads and the cleanup state reads. Every other request keeps `Accept-Encoding: identity`
   * from the client headers, which file transfers need for exact bytes.
   */
  private compressed_json(input: HttpRequest, limit = settings.MAX_ENVELOPE_BYTES) {
    return this.sessions.request(
      { ...input, headers: { ...input.headers, 'Accept-Encoding': 'gzip' } },
      { ...this.headers, ...(input.body ? { 'Content-Type': 'application/json' } : {}) },
      async (response) => ({
        status: response.statusCode!,
        body: await read_bounded_json(response, limit),
      }),
    );
  }
  async report_failures(body: Buffer, signal: AbortSignal) {
    return (
      await this.json(
        {
          loop: 'failures',
          method: 'POST',
          path: '/api/executor/client-events',
          body,
          signal,
          timeout: FAILURE_TIMEOUT_SECONDS,
        },
        16384,
      )
    ).status;
  }
  async skill_part(key: string, offset: number, signal: AbortSignal) {
    const reply = await this.json({
      loop: 'downloads',
      method: 'GET',
      path: '/api/executor/skills/' + key + '/' + offset,
      timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
      signal,
    });
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    return reply.body;
  }
  async send_skills(id: string, bytes: Buffer, signal: AbortSignal) {
    for (let offset = 0; offset < bytes.length; offset += settings.MAX_ENVELOPE_BYTES) {
      const reply = await this.json({
        loop: 'downloads',
        method: 'PUT',
        path: '/api/executor/skills/' + encodeURIComponent(id) + '/' + offset,
        body: bytes.subarray(offset, offset + settings.MAX_ENVELOPE_BYTES),
        timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
        signal,
      });
      if (reply.status !== 204) throw http_error(reply.status, reply.body);
    }
  }
  async lease(request: LeaseRequest, signal?: AbortSignal) {
    const reply = await this.json({
      loop: 'lease',
      method: 'POST',
      path: '/api/executor/lease',
      body: encode_bounded(request, 'LeaseRequest'),
      timeout: settings.LEASE_TIMEOUT_SECONDS,
      signal,
    });
    if (reply.status === 200) return decode_bounded(reply.body, 'LeaseReply');
    if (reply.status === 409) {
      try {
        return decode_bounded(reply.body, 'LeaseRefused');
      } catch (error) {
        if (!(error instanceof Error)) throw error;
      }
    }
    throw http_error(reply.status, reply.body);
  }
  async poll_commands(
    after: number,
    hold_seconds: number,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    const query = new URLSearchParams({
      after: String(after),
      wait: String(Math.trunc(hold_seconds)),
    });
    const reply = await this.compressed_json(
      {
        loop: 'poll',
        method: 'GET',
        path: `/api/executor/commands?${query}`,
        timeout: settings.COMMAND_POLL_TIMEOUT_SECONDS,
        signal,
      },
      settings.MAX_MAILBOX_POLL_BYTES,
    );
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    return reply.body;
  }
  async report_outcomes(body: CanonicalReader, signal: AbortSignal): Promise<CommandOutcomeReply> {
    if (
      !Number.isSafeInteger(body.byte_count) ||
      body.byte_count <= 0 ||
      body.byte_count > settings.MAX_COMMAND_OUTCOME_REPORT_BYTES
    )
      throw new ExecutorValidationError('body exceeds its size limit');
    const reply = await this.json({
      loop: 'outcomes',
      method: 'POST',
      path: '/api/executor/commands/outcomes',
      body,
      byte_count: body.byte_count,
      headers: { 'Content-Length': String(body.byte_count) },
      timeout: settings.COMMAND_OUTCOME_TIMEOUT_SECONDS,
      signal,
    });
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    return decode_bounded(reply.body, 'CommandOutcomeReply');
  }
  async post_items(conversation_id: string, batch: ItemBatch, signal?: AbortSignal) {
    const reply = await this.json(
      {
        loop: 'items',
        method: 'POST',
        path: `/api/executor/conversations/${encodeURIComponent(conversation_id)}/items`,
        body: encode_bounded(batch, 'ItemBatch', { limit: settings.MAX_ITEM_BATCH_BYTES }),
        timeout: settings.ITEM_BATCH_TIMEOUT_SECONDS,
        signal,
      },
      settings.MAX_ITEM_BATCH_BYTES,
    );
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    return decode_bounded(reply.body, 'ItemBatchReply', { limit: settings.MAX_ITEM_BATCH_BYTES });
  }
  preview_channel(generation: string, port: number) {
    return this.sessions.websocket(
      `/api/executor/previews/${generation}/connect?port=${port}`,
      this.headers,
    );
  }
  /** The home names the channel in its request. */
  channel(id: string) {
    return this.sessions.websocket(`/api/executor/channels/${id}/connect`, this.headers);
  }
  /** The one report that the server takes from a removed machine. */
  async report_kept_work(kept: KeptWork, signal?: AbortSignal): Promise<void> {
    const reply = await this.json({
      loop: 'reads',
      method: 'POST',
      path: '/api/executor/kept-work',
      body: encode_bounded(kept, 'KeptWork'),
      timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
      signal,
    });
    if (reply.status !== 204) throw http_error(reply.status, reply.body);
  }
  async backend_changed(key: string, signal: AbortSignal): Promise<void> {
    const reply = await this.json({
      loop: 'reads',
      method: 'POST',
      path: `/api/executor/backends/${encodeURIComponent(key)}/changed`,
      timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
      signal,
    });
    if (reply.status !== 202) throw http_error(reply.status, reply.body);
  }
  async backend_secret(id: string, signal?: AbortSignal): Promise<string> {
    const reply = await this.json({
      loop: 'reads',
      method: 'GET',
      path: `/api/executor/backend-secrets/${encodeURIComponent(id)}`,
      timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
      signal,
    });
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    const value = decode_bounded(reply.body, 'JsonObject');
    if (typeof value.return_url !== 'string')
      throw new ExecutorValidationError('The sign-in return address is unavailable.');
    return value.return_url;
  }
  async agent_sign_in(backend_key: string, signal: AbortSignal): Promise<AgentSignInMaterial> {
    const reply = await this.json({
      loop: 'reads',
      method: 'GET',
      path: `${AGENT_SIGN_IN_PATH}/${encodeURIComponent(backend_key)}`,
      timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
      signal,
    });
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    const { secret, ends_in_ms, renew_in_ms } = decode_bounded(reply.body, 'JsonObject');
    if (typeof secret !== 'string' || !is_time(ends_in_ms) || !is_time(renew_in_ms))
      throw new ExecutorValidationError('The sign-in of the home is unavailable.');
    return { secret, ends_in_ms, renew_in_ms };
  }
  async upload_message_attachment(
    sender: ChildReference | CommandRunIdentity,
    target: { kind: string; id: string },
    message_id: string,
    filename: string,
    byte_count: number,
    body: AsyncIterable<Uint8Array>,
    signal: AbortSignal,
    any_size = false,
  ): Promise<JsonObject> {
    return await this.sessions.request(
      {
        loop: 'items',
        method: 'PUT',
        path: message_attachment_path(
          EXECUTOR_MESSAGE_ATTACHMENT_PATH,
          target,
          message_id,
          filename,
          any_size,
        ),
        body,
        byte_count,
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(byte_count),
          ...('attempt_id' in sender
            ? {
                [ATTACHMENT_RUN_HEADER]: Buffer.from(encode_bounded(sender, 'JsonObject')).toString(
                  'base64url',
                ),
              }
            : {
                [ATTACHMENT_CHILD_HEADER]: Buffer.from(
                  encode_bounded(sender, 'ChildReference'),
                ).toString('base64url'),
              }),
        },
        stall_timeout: settings.FILE_TRANSFER_STALL_SECONDS,
        signal,
      },
      this.headers,
      async (response) => {
        const bytes = await read_bounded(response, settings.MAX_ENVELOPE_BYTES);
        if (response.statusCode !== 200) throw http_error(response.statusCode!, bytes);
        return decode_bounded(bytes, 'JsonObject');
      },
    );
  }
  async read(request: LiveReadRequest, signal?: AbortSignal) {
    const reply = await this.compressed_json({
      loop: 'reads',
      method: 'POST',
      path: '/api/executor/reads',
      body: encode_bounded(request, 'LiveReadRequest'),
      timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
      signal,
    });
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    return decode_bounded(reply.body, 'JsonObject');
  }
  async commit_author(signal: AbortSignal): Promise<CommitAuthor | null> {
    const reply = await this.json({
      loop: 'reads',
      method: 'GET',
      path: COMMIT_AUTHOR_PATH,
      timeout: settings.COMMIT_AUTHOR_TIMEOUT_SECONDS,
      signal,
    });
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    const { author } = decode_bounded(reply.body, 'JsonObject');
    return author as unknown as CommitAuthor | null;
  }
  /** One request of `git` or `gh`. Both bodies pass as they come, and nothing sets a time limit. */
  async github(
    request: RelayRequest,
    body: Readable | null,
    reply: (answer: RelayAnswer, body: Readable) => Promise<void>,
    signal?: AbortSignal,
  ): Promise<void> {
    await this.sessions.request(
      {
        loop: 'github',
        method: 'POST',
        path: GITHUB_RELAY_PATH,
        headers: {
          [GITHUB_REQUEST_HEADER]: to_header(request),
          'Content-Type': 'application/octet-stream',
        },
        ...(body ? { body } : {}),
        signal,
      },
      this.headers,
      async (response) => {
        const answer = response.headers[GITHUB_ANSWER_HEADER];
        if (response.statusCode !== 200 || typeof answer !== 'string')
          throw http_error(
            response.statusCode!,
            await read_bounded(response, settings.MAX_ENVELOPE_BYTES),
          );
        await reply(from_header(answer) as RelayAnswer, response);
      },
    );
  }
  /** One try. The service can do an action again if this repeats. */
  async service_call(call: ServiceCall, signal?: AbortSignal): Promise<JsonObject> {
    return await this.sessions.request(
      {
        loop: 'services',
        method: 'POST',
        path: SERVICE_CALL_PATH,
        headers: { 'Content-Type': 'application/json' },
        body: encode_bounded(call, 'ServiceCall'),
        timeout: SERVICE_CALL_SECONDS,
        signal,
      },
      this.headers,
      async (response) => {
        const bytes = await read_bounded(response, settings.MAX_ENVELOPE_BYTES);
        if (response.statusCode !== 200) throw http_error(response.statusCode!, bytes);
        return decode_bounded(bytes, 'JsonObject');
      },
    );
  }
  /** Direct, single-try delivery of a copied connection's secret to the home. Never retries or writes to disk. */
  async deliver_connection_copy(
    payload: ConnectionCopySecretPayload,
    signal?: AbortSignal,
  ): Promise<boolean> {
    try {
      return await this.sessions.request(
        {
          loop: 'services',
          method: 'POST',
          path: CONNECTION_COPY_PATH,
          headers: { 'Content-Type': 'application/json' },
          body: Buffer.from(JSON.stringify(payload), 'utf8'),
          timeout: SERVICE_CALL_SECONDS,
          signal,
        },
        this.headers,
        async (response) => {
          await read_bounded(response, settings.MAX_ENVELOPE_BYTES);
          return response.statusCode === 200 || response.statusCode === 204;
        },
      );
    } catch {
      return false;
    }
  }
  /** The copy of the connections. It can be large, because it has the tools of added services. */
  async connections_copy(signal?: AbortSignal): Promise<Replica> {
    const reply = await this.compressed_json(
      {
        loop: 'services',
        method: 'GET',
        path: CONNECTIONS_COPY_PATH,
        timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
        signal,
      },
      MAXIMUM_COPY_BYTES,
    );
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    return JSON.parse(reply.body.toString('utf8')) as Replica;
  }
  async connections_done(done: readonly DoneAlone[], signal?: AbortSignal): Promise<void> {
    const reply = await this.json({
      loop: 'services',
      method: 'POST',
      path: DONE_ALONE_PATH,
      body: encode_bounded({ done } as unknown as JsonObject, 'JsonObject'),
      timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
      signal,
    });
    if (reply.status !== 204) throw http_error(reply.status, reply.body);
  }
  /** Fails if the home does not answer in this time. */
  async ping(milliseconds: number): Promise<void> {
    await this.sessions.request(
      {
        loop: 'services',
        method: 'GET',
        path: SERVER_LOCATION_PATH,
        signal: AbortSignal.timeout(milliseconds),
      },
      this.headers,
      async (response) => {
        const bytes = await read_bounded(response, settings.MAX_ENVELOPE_BYTES);
        if (response.statusCode !== 200) throw http_error(response.statusCode!, bytes);
      },
    );
  }
  /** One credential value for a running command. The home decides whether it serves it. */
  async command_run_credential(
    read: CommandRunCredentialRead,
    signal?: AbortSignal,
  ): Promise<string> {
    const reply = await this.json({
      loop: 'reads',
      method: 'POST',
      path: '/api/executor/command-runs/credential',
      body: encode_bounded(read, 'CommandRunCredentialRead'),
      timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
      signal,
    });
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    return decode_bounded(reply.body, 'CommandRunCredentialValue').value;
  }
  async workspace_states(
    ticket_ids: readonly string[],
    signal?: AbortSignal,
    simulator_issuer?: string,
  ): Promise<WorkspaceStates> {
    const reply = await this.compressed_json(
      {
        loop: 'reads',
        method: 'POST',
        path: '/api/executor/workspaces/states',
        body: encode_bounded(
          { ticket_ids: [...ticket_ids], ...(simulator_issuer ? { simulator_issuer } : {}) },
          'WorkspaceStatesRequest',
          {
            limit: settings.MAX_WORKSPACE_STATES_BYTES,
          },
        ),
        timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
        signal,
      },
      settings.MAX_WORKSPACE_STATES_BYTES,
    );
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    const result = decode_bounded(reply.body, 'WorkspaceStatesReply', {
      limit: settings.MAX_WORKSPACE_STATES_BYTES,
    });
    return { ...result, states: result.states.map(workspace_from_wire) };
  }
  /** Null from a home that is too old for the question. */
  async deleted_manager_ids(
    manager_ids: readonly string[],
    signal?: AbortSignal,
  ): Promise<readonly string[] | null> {
    const limit = settings.MAX_WORKSPACE_STATES_BYTES;
    const reply = await this.compressed_json(
      {
        loop: 'reads',
        method: 'POST',
        path: '/api/executor/workspaces/states',
        body: encode_bounded(
          { ticket_ids: [], manager_ids: [...manager_ids] },
          'WorkspaceStatesRequest',
          { limit },
        ),
        timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
        signal,
      },
      limit,
    );
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    return (
      decode_bounded(reply.body, 'WorkspaceStatesReply', { limit }).deleted_manager_ids ?? null
    );
  }
  /** Null from a home that is too old for the question. */
  async removed_accounts(
    account_folders: readonly AgentAccountFolder[],
    signal?: AbortSignal,
  ): Promise<readonly AgentAccountFolder[] | null> {
    const limit = settings.MAX_WORKSPACE_STATES_BYTES;
    const reply = await this.compressed_json(
      {
        loop: 'reads',
        method: 'POST',
        path: '/api/executor/workspaces/states',
        body: encode_bounded(
          { ticket_ids: [], account_folders: [...account_folders] },
          'WorkspaceStatesRequest',
          { limit },
        ),
        timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
        signal,
      },
      limit,
    );
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    return decode_bounded(reply.body, 'WorkspaceStatesReply', { limit }).removed_accounts ?? null;
  }
  async register_workspace(
    child: ChildReference,
    workspace: WorkspaceIdentity,
    signal?: AbortSignal,
  ): Promise<void> {
    const reply = await this.json({
      loop: 'reads',
      method: 'POST',
      path: '/api/executor/workspaces/register',
      body: encode_bounded({ child, workspace }, 'WorkspaceRegistrationRequest'),
      timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
      signal,
    });
    if (reply.status !== 204) throw http_error(reply.status, reply.body);
  }
  async report_worker_setup(child: ChildReference, step: WorkerSetupReport['step']): Promise<void> {
    const reply = await this.json({
      loop: 'reads',
      method: 'POST',
      path: '/api/executor/workspaces/setup',
      body: encode_bounded({ child, step }, 'WorkerSetupReport'),
      timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
    });
    if (reply.status !== 204) throw http_error(reply.status, reply.body);
  }
  async retire_workspace(
    state: WorkspaceState,
    workspace: WorkspaceIdentity,
    options: { signal?: AbortSignal } = {},
  ): Promise<boolean> {
    const reply = await this.json({
      loop: 'reads',
      method: 'POST',
      path: '/api/executor/workspaces/retire',
      body: encode_bounded(
        { state: workspace_to_wire(state), workspace, replay: false },
        'WorkspaceRetirementRequest',
      ),
      timeout: settings.LIVE_READ_TIMEOUT_SECONDS,
      signal: options.signal,
    });
    if (reply.status !== 200) throw http_error(reply.status, reply.body);
    return decode_bounded(reply.body, 'WorkspaceRetirementReply').authorized;
  }
  reset(): Promise<void> {
    return this.sessions.reset();
  }
  stop(options: StopOptions): Promise<void> {
    return observe_shutdown(
      this.sessions.close(),
      options,
      'Mac HTTP requests remain unfinished at the shutdown deadline.',
    );
  }
  settled(): Promise<void> {
    return this.sessions.settled();
  }
}
