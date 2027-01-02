import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { is_record } from '../../../core/records.ts';
import { with_message_attachment } from '../../../message_delivery/local_attachment.ts';
import { setTimeout as sleep } from 'node:timers/promises';
import { is_os_error } from '../../../core/system_errors.ts';
import { MachinePermissionDenied } from '../runner/contracts.ts';
import { FifoLock } from '../../../conversation/runtime/state.ts';
import {
  observe_shutdown,
  is_shutdown_business_cancellation,
} from '../../../conversation/shutdown.ts';
import { ServerLifecycleError } from '../../../lifecycle/contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import { scalar_text } from '../../../cli/text.ts';
import { as_object, decode_value, ExecutorValidationError } from '../../protocol.ts';
import type {
  ChildReference,
  CliWrite,
  AcceptanceReceipt,
  IpcRequest,
  IpcResponse,
  JsonObject,
  LiveReadRequest,
  ServiceCall,
} from '../../wire.generated.ts';
import { NO_ANSWER_MESSAGE } from '../../../connections/contracts.ts';
import { answer_from_copy, HomeIsAway } from '../../../connections/replica/door.ts';
import { waiting_agent } from './outbox.ts';
import { action_request } from '../../../connections/request.ts';
import { PlannerError } from '../../../core/contracts.ts';
import {
  COMMAND_REQUEST_PATH,
  SERVICE_CALL_OPERATION,
  SERVICE_RUN_PATH,
} from '../../service_calls.ts';
import type { WaitingAgent } from '../../../connections/replica/door.ts';
import { safe_component } from '../files.ts';
import { CLI_RESULT_TIMEOUT_SECONDS, CLI_READ_RETRY_SECONDS } from '../configuration.ts';
import { same_reference } from '../../child_reference.ts';
import { ExecutorHttpError, HttpTimeout, was_not_taken } from '../transport/errors.ts';
import { failure_detail } from '../failure_detail.ts';
import type { GatewayOptions, Publication } from './contracts.ts';
import { GatewayListener } from './listener.ts';
import { child_ticket_id } from '../runner/logic/child_owner.ts';
import { COMMAND_RUN_CREDENTIAL_READ_PATH } from '../../../command_runs/contracts.ts';
import type { CommandRunIdentity } from '../../../command_runs/contracts.ts';
const monotonic = () => {
  const [seconds, nanoseconds] = process.hrtime();
  return seconds + nanoseconds / 1_000_000_000;
};
class GatewayConnectionError extends Error {}
const as_the_home_tells = ({ code, message }: PlannerError): JsonObject => ({
  error: { code, message, detail: {} },
});
const permission = (message: string) => new MachinePermissionDenied(message);
const connection = (message: string) => new GatewayConnectionError(message);

/** A repeat uploads its files again, so only the IDs of the uploads can differ. */
function is_same_write(
  earlier: Pick<CliWrite, 'operation' | 'arguments'>,
  now: Pick<CliWrite, 'operation' | 'arguments'>,
): boolean {
  const plain = ({ operation, arguments: given }: typeof now) => {
    const { attachment_upload_ids: ids, files, ...body } = is_record(given.body) ? given.body : {};
    return {
      ...{ operation, given: { ...given, body } },
      ids: Array.isArray(ids) ? ids.length : 0,
      files: is_record(files) ? Object.keys(files).sort() : [],
    };
  };
  return isDeepStrictEqual(plain(earlier), plain(now));
}

export class AgentGateway {
  private readonly options: GatewayOptions;
  readonly controller = new AbortController();
  exit_committed = false;
  private closed = false;
  private reported = false;
  private readonly publishing = new Map<string, Publication>();
  private readonly operations = new Set<Promise<unknown>>();
  private readonly failures = new Set<unknown>();
  private readonly quiesce_lock = new FifoLock();
  private readonly listener: GatewayListener;
  private cleanup: Promise<void> | undefined;
  private resolve_actual!: () => void;
  private reject_actual!: (error: unknown) => void;
  private readonly actual = new Promise<void>((resolve, reject) => {
    this.resolve_actual = resolve;
    this.reject_actual = reject;
  });
  constructor(options: GatewayOptions) {
    this.options = options;
    void this.actual.catch(() => {});
    this.listener = new GatewayListener(
      (request) => this.handle(request),
      (error) => this.failed(error),
    );
  }
  start(socket_path: string): Promise<void> {
    this.assert_open();
    return this.listener.start(socket_path);
  }
  private assert_open(): void {
    if (this.closed) throw new ServerLifecycleError('Mac IPC gateway is shutting down.');
  }
  private failed(error: unknown): void {
    this.failures.add(error);
    if (!this.reported) {
      this.reported = true;
      this.closed = true;
      console.warn('Mac IPC task failed:', failure_detail(error));
      try {
        this.options.on_failure(error instanceof Error ? error : new Error(String(error)));
      } catch (failure) {
        this.failures.add(failure);
      }
    }
  }
  handle(request: IpcRequest): Promise<IpcResponse> {
    this.assert_open();
    const task = Promise.resolve().then(() => this.dispatch(request));
    this.operations.add(task);
    void task.then(
      () => this.operations.delete(task),
      (error) => {
        this.operations.delete(task);
        if (
          !this.closed ||
          !(error instanceof ServerLifecycleError || is_shutdown_business_cancellation(error))
        )
          this.failed(error);
      },
    );
    return task;
  }
  private async dispatch(request: IpcRequest): Promise<IpcResponse> {
    this.assert_open();
    try {
      if (request.operation === 'health')
        return {
          request_id: request.request_id,
          result: as_object(
            this.options.presence.status(this.options.runner.admission_stopped),
            'MacLocalStatus',
          ),
          error: null,
        };
      if (request.operation === 'quiesce') return await this.quiesce(request);
      // Older Worker CLIs still send preview requests, so this refusal must stay.
      if (request.operation === 'preview')
        throw new ExecutorValidationError(
          'This machine no longer publishes previews for Workers. Ask The Boss to publish it',
        );
      // A running command has its own identity, never the one of an agent.
      const command_run =
        this.options.runner.command_runs?.identify(request.child_id, request.capability) ?? null;
      let deadline = monotonic() + CLI_RESULT_TIMEOUT_SECONDS;
      if (request.response_deadline != null) {
        if (!Number.isFinite(request.response_deadline))
          throw new ExecutorValidationError('invalid IPC response deadline');
        deadline = Math.min(deadline, request.response_deadline);
      }
      if (
        !command_run &&
        request.operation === 'read' &&
        request.payload.path === COMMAND_RUN_CREDENTIAL_READ_PATH
      )
        throw new ExecutorValidationError(
          'Only a running command can read a credential value. Agents use credential names.',
        );
      const child = command_run
        ? null
        : this.options.runner.authenticate(request.child_id, request.capability);
      const incoming =
        request.operation === 'write' ? decode_value(request.payload, 'IpcWritePayload') : null;
      if (incoming) {
        safe_component(request.request_id);
        if (this.options.runner.admission_stopped) throw permission('executor admission stopped');
        if (
          incoming.operation === 'simulator.clone' ||
          incoming.operation === 'simulator.handoff'
        ) {
          const { simulators, runner } = this.options;
          const ticket = command_run?.ticket_id ?? (child && child_ticket_id(child.owner));
          const workspace = child
            ? child.workspace
            : runner.command_runs!.workspace(command_run!.ticket_id);
          if (!simulators || !ticket || !workspace)
            throw permission('Only a Mac Ticket Worker can manage a simulator.');
          // Keep the child busy through registration, even if the CLI disconnects.
          const work = async () => {
            try {
              if (incoming.operation === 'simulator.handoff')
                return { udid: await simulators.handoff(ticket, incoming.arguments.udid) };
              return {
                udid: await simulators.create(ticket, workspace, incoming.arguments.source),
              };
            } catch (error) {
              return new ExecutorValidationError(failure_detail(error));
            }
          };
          const result = child ? await runner.source_work(child.reference, work) : await work();
          if (result instanceof Error) throw result;
          return { request_id: request.request_id, result, error: null };
        }
        if (incoming.operation === 'message.attach') {
          const { target, message_id, path, filename } = incoming.arguments;
          const any_size = incoming.arguments.any_size === true;
          if (
            !is_record(target) ||
            typeof target.kind !== 'string' ||
            typeof target.id !== 'string' ||
            typeof message_id !== 'string' ||
            typeof path !== 'string' ||
            !isAbsolute(path) ||
            typeof filename !== 'string'
          )
            throw new ExecutorValidationError('Invalid message attachment.');
          const client = this.options.client;
          if (!client?.upload_message_attachment)
            throw connection('Home unavailable for attachments.');
          // A file of any size can take long. The transport stops it when no data moves.
          const signal = any_size
            ? this.controller.signal
            : AbortSignal.any([
                this.controller.signal,
                AbortSignal.timeout(Math.max(1, Math.ceil((deadline - monotonic()) * 1000))),
              ]);
          const recipient = { kind: target.kind, id: target.id };
          try {
            const result = await with_message_attachment(
              path,
              (name, count, chunks) =>
                client.upload_message_attachment!(
                  child?.reference ?? command_run!,
                  recipient,
                  message_id,
                  name,
                  count,
                  chunks,
                  signal,
                  any_size,
                ),
              filename,
              any_size,
            );
            return { request_id: request.request_id, result, error: null };
          } catch (error) {
            const reason =
              error instanceof ExecutorHttpError && error.status === 404
                ? 'Update Home before sending attachments.'
                : failure_detail(error);
            throw new ExecutorValidationError(`Could not attach ${filename}. ${reason}`);
          }
        }
      }
      if (!child) return await this.command_run_request(request, command_run!);
      if (request.operation === 'read') {
        if (this.options.client === null)
          throw connection('VPS unavailable; reads never use journal');
        let result: JsonObject;
        try {
          const read = {
            child: child.reference,
            path: scalar_text(request.payload.path),
            params: (request.payload.params ?? {}) as JsonObject,
          };
          const from_copy = child.asks_first ? null : answer_from_copy(read.path, read.params);
          const at_home = (patient: boolean) => this.read_through_restart(read, deadline, patient);
          result = (await (from_copy
            ? this.options.connections.look(from_copy, at_home)
            : at_home(true))) as JsonObject;
        } catch (error) {
          if (error instanceof ExecutorValidationError) throw error;
          if (error instanceof PlannerError)
            return {
              request_id: request.request_id,
              result: as_the_home_tells(error),
              error: null,
            };
          if (error instanceof ExecutorHttpError) {
            if (error.status === 400 && error.message === 'unsupported executor read')
              throw new ExecutorValidationError(
                'This read is not supported by Home yet; update Home before retrying',
              );
            if (error.status === 400)
              throw new ExecutorValidationError(error.message || 'read refused');
            if (error.status === 403) throw permission(error.message || 'read forbidden');
            throw connection(`VPS read failed: HTTP ${error.status} ${error.code}`);
          }
          throw connection(`VPS read failed: ${error instanceof Error ? error.name : 'Error'}`);
        }
        return { request_id: request.request_id, result, error: null };
      }
      if (request.operation === 'retry') {
        const submission = safe_component(
          decode_value(request.payload, 'IpcRetryPayload').submission_id,
        );
        const publication = this.publishing.get(submission);
        if (publication !== undefined) {
          if (!same_reference(publication.child, child.reference))
            throw permission('submission belongs to another executor child');
          return this.unconfirmed(request.request_id, submission, 'preparing');
        }
        const record = this.own_write(submission, child.reference);
        if (record === null) return this.unconfirmed(request.request_id, submission, 'unknown');
        return record.receipt === null
          ? this.unconfirmed(request.request_id, submission, 'queued')
          : this.receipt_response(request.request_id, record.receipt);
      }
      if (request.operation === 'forget_answer') {
        const submission = safe_component(
          decode_value(request.payload, 'IpcRetryPayload').submission_id,
        );
        const record = this.own_write(submission, child.reference);
        if (record?.receipt === null)
          throw new ExecutorValidationError('This write has no answer yet.');
        this.options.outbox.forget_answer(submission);
        return { request_id: request.request_id, result: {}, error: null };
      }
      if (!incoming) throw new ExecutorValidationError('unsupported executor IPC operation');
      const submission = request.request_id;
      if (incoming.operation === SERVICE_CALL_OPERATION) {
        const { runner, outbox } = this.options;
        const agent = waiting_agent(child, runner, outbox);
        const caller = { child: child.reference, command_run: null };
        return await this.service_write(
          request.request_id,
          caller,
          incoming.arguments,
          agent,
          child.asks_first,
        );
      }
      const earlier = this.own_write(submission, child.reference);
      if (earlier && !is_same_write(decode_value(earlier.envelope.payload, 'CliWrite'), incoming))
        throw new ExecutorValidationError('This ID already names another write.');
      const write = {
        operation: incoming.operation,
        arguments: incoming.arguments,
        child: child.reference,
        turn: child.active_turn,
      };
      const task = this.options.runner.source_work(child.reference, () =>
        this.options.outbox.add(
          write,
          submission,
          child_ticket_id(child.owner),
          false,
          incoming.keep_answer,
        ),
      );
      const publication = { child: child.reference, task };
      this.publishing.set(submission, publication);
      this.operations.add(task);
      void task.then(
        () => this.release_publication(submission, publication),
        (error) => {
          // The runner also retains the raw source failure. Unknown is not acceptance.
          this.failures.add(error);
          console.warn('Mac IPC publication failed:', failure_detail(error));
          this.release_publication(submission, publication);
        },
      );
      const completed = await this.wait_publication(task, deadline);
      if (!completed) return this.unconfirmed(request.request_id, submission, 'preparing');
      const settled = await Promise.allSettled([task]);
      if (settled[0].status === 'rejected')
        return this.unconfirmed(request.request_id, submission, 'unknown');
      const receipt = await this.options.outbox.wait_confirmed(
        submission,
        Math.max(0, deadline - monotonic()),
        this.controller.signal,
      );
      return receipt === null
        ? this.unconfirmed(request.request_id, submission, 'queued')
        : this.receipt_response(request.request_id, receipt);
    } catch (error) {
      const code =
        error instanceof ExecutorValidationError
          ? 'validation'
          : error instanceof MachinePermissionDenied
            ? 'agent_forbidden'
            : error instanceof GatewayConnectionError || is_os_error(error)
              ? 'connection'
              : null;
      if (code === null) throw error;
      return {
        request_id: request.request_id,
        result: null,
        error: { code, message: (error as Error).message, detail: {} },
      };
    }
  }
  /** After a restart the agent is a new child, so a write belongs to its conversation. */
  private own_write(submission: string, child: ChildReference) {
    const record = this.options.outbox.lookup(submission);
    if (
      record !== null &&
      (record.envelope.kind !== 'cli_write' ||
        record.envelope.conversation_id !== child.conversation_id)
    )
      throw permission('submission belongs to another conversation');
    return record;
  }
  /** The home checks the open attempt before it serves a command as its Worker. */
  private async command_run_request(
    request: IpcRequest,
    command_run: CommandRunIdentity,
  ): Promise<IpcResponse> {
    const { operation, payload } = request;
    const caller = { child: null, command_run };
    if (operation === 'write' && payload.operation === SERVICE_CALL_OPERATION)
      return await this.service_write(request.request_id, caller, payload.arguments, null);
    if (operation === 'read' && typeof payload.path === 'string') {
      if (payload.path === COMMAND_RUN_CREDENTIAL_READ_PATH)
        return await this.command_run_credential(request, command_run);
      const url = new URL(payload.path, 'http://home');
      for (const [name, value] of Object.entries((payload.params ?? {}) as JsonObject))
        for (const item of Array.isArray(value) ? value : [value])
          if (item !== null)
            url.searchParams.append(name, typeof item === 'string' ? item : JSON.stringify(item));
      const result = await this.service_call(
        { ...caller, path: url.pathname + url.search, body: null },
        null,
      );
      return { request_id: request.request_id, result, error: null };
    }
    if (
      operation === 'write' &&
      payload.operation === 'cli.request' &&
      is_record(payload.arguments)
    ) {
      const result = await this.service_call(
        { ...caller, path: COMMAND_REQUEST_PATH, body: payload.arguments as JsonObject },
        null,
        true,
      );
      return { request_id: request.request_id, result, error: null };
    }
    throw new ExecutorValidationError('Unsupported command run request.');
  }
  private async service_write(
    request_id: string,
    caller: Pick<ServiceCall, 'child' | 'command_run'>,
    given: unknown,
    agent: WaitingAgent | null,
    only_at_home = false,
  ): Promise<IpcResponse> {
    const { path, body } = is_record(given) ? given : {};
    if (typeof path !== 'string' || !is_record(body))
      throw new ExecutorValidationError('Invalid service call.');
    const result = await this.service_call(
      { ...caller, path, body: body as JsonObject },
      agent,
      only_at_home,
    );
    return { request_id, result, error: null };
  }
  /**
   * A running command's credential read goes to the home as that run. The run remembers the
   * value before the command sees it, so the run record never holds it.
   */
  private async command_run_credential(
    request: IpcRequest,
    run: CommandRunIdentity,
  ): Promise<IpcResponse> {
    const params = request.payload.params;
    const name = is_record(params) ? params.name : undefined,
      field = is_record(params) ? (params.field ?? null) : undefined;
    if (typeof name !== 'string' || (field !== null && typeof field !== 'string'))
      throw new ExecutorValidationError('A credential read names one credential.');
    const client = this.options.client;
    if (!client?.command_run_credential)
      throw connection('Home unavailable; credentials stay on the home.');
    let value: string;
    try {
      value = await client.command_run_credential(
        { attempt_id: run.attempt_id, ticket_id: run.ticket_id, name, field },
        AbortSignal.any([
          this.controller.signal,
          AbortSignal.timeout(CLI_RESULT_TIMEOUT_SECONDS * 1000),
        ]),
      );
    } catch (error) {
      if (error instanceof ExecutorHttpError) {
        // The home's reason is what the command's author needs, so it stays readable.
        if (error.status === 403 || error.status === 400)
          throw new ExecutorValidationError(error.message || 'credential read refused');
        throw connection(`Home credential read failed: HTTP ${error.status} ${error.code}`);
      }
      throw connection(
        `Home credential read failed: ${error instanceof Error ? error.name : 'Error'}`,
      );
    }
    this.options.runner.command_runs!.remember(run.attempt_id, name, value);
    return { request_id: request.request_id, result: { value }, error: null };
  }
  /**
   * A running command has no conversation, so no message can wake it. Each request
   * of an agent that asks first goes to the home.
   */
  private async service_call(
    call: ServiceCall,
    agent: WaitingAgent | null,
    only_at_home = false,
  ): Promise<JsonObject> {
    const { client, connections } = this.options;
    const { path, body } = call;
    const at_home = async (signal?: AbortSignal) => {
      if (!client?.service_call) throw connection('The home is not available. Nothing was sent.');
      return await client.service_call(
        call,
        AbortSignal.any([this.controller.signal, ...(signal ? [signal] : [])]),
      );
    };
    const from_copy = body === null ? answer_from_copy(path, {}) : null;
    try {
      if (only_at_home) return (await at_home()) as JsonObject;
      if (from_copy) return (await connections.look(from_copy, () => at_home())) as JsonObject;
      return (await (path === SERVICE_RUN_PATH && body
        ? connections.run(agent, action_request(body), at_home)
        : connections.only_at_home(agent, at_home))) as JsonObject;
    } catch (error) {
      if (error instanceof HomeIsAway) throw connection(error.message);
      if (error instanceof PlannerError) return as_the_home_tells(error);
      if (was_not_taken(error))
        throw connection(
          error instanceof ExecutorHttpError && error.message
            ? `${error.message} Nothing was done. Try again later.`
            : 'The home is not available. Nothing was sent.',
        );
      if (error instanceof ExecutorValidationError || error instanceof GatewayConnectionError)
        throw error;
      if (error instanceof ExecutorHttpError && error.status < 500) {
        if (error.status === 403) throw permission(error.message || 'The home refused this.');
        throw new ExecutorValidationError(error.message || 'The home refused this.');
      }
      throw new ExecutorValidationError(NO_ANSWER_MESSAGE);
    }
  }
  /** Reads have no effects. Only transport failures and temporary refusals repeat. */
  private async read_through_restart(
    request: LiveReadRequest,
    deadline: number,
    patient: boolean,
  ): Promise<JsonObject> {
    const signal = AbortSignal.any([
      this.controller.signal,
      AbortSignal.timeout(Math.max(1, Math.ceil((deadline - monotonic()) * 1000))),
    ]);
    for (;;) {
      try {
        signal.throwIfAborted();
        return await this.options.client!.read(request, signal);
      } catch (error) {
        const temporary =
          error instanceof ExecutorHttpError
            ? [408, 429, 502, 503, 504].includes(error.status) || error.code === 'retry_later'
            : error instanceof HttpTimeout ||
              is_os_error(error) ||
              (error instanceof Error &&
                'code' in error &&
                error.code === 'ERR_STREAM_PREMATURE_CLOSE');
        if (!patient || !temporary || signal.aborted || monotonic() >= deadline) throw error;
        await sleep(
          Math.min(CLI_READ_RETRY_SECONDS, Math.max(0, deadline - monotonic())) * 1000,
          undefined,
          { signal },
        );
      }
    }
  }
  private release_publication(submission: string, publication: Publication): void {
    if (this.publishing.get(submission) === publication) this.publishing.delete(submission);
    this.operations.delete(publication.task);
  }
  private wait_publication(task: Promise<unknown>, deadline: number): Promise<boolean> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (done: boolean) => {
        clearTimeout(timer);
        this.controller.signal.removeEventListener('abort', abort);
        resolve(done);
      };
      const abort = () => finish(false);
      this.controller.signal.addEventListener('abort', abort, { once: true });
      if (this.controller.signal.aborted) {
        finish(false);
        return;
      }
      timer = setTimeout(() => finish(false), Math.max(0, deadline - monotonic()) * 1000);
      void task.then(
        () => finish(true),
        () => finish(true),
      );
    });
  }
  private async quiesce(request: IpcRequest): Promise<IpcResponse> {
    const maintenance = decode_value(request.payload, 'QuiesceRequest');
    return this.quiesce_lock.run(async () => {
      this.controller.signal.throwIfAborted();
      this.options.runner.seal_admission();
      await this.options.settle_catalogs(this.controller.signal);
      const quiescence = await this.options.runner.quiesce(this.controller.signal);
      const ready =
        quiescence.admission_stopped &&
        quiescence.idle_children_stopped &&
        [
          quiescence.active_turn_count,
          quiescence.pending_callback_count,
          quiescence.uncertain_operation_count,
          quiescence.unsent_entry_count,
        ].every((n) => n === 0);
      const exit_committed = ready && maintenance.exit_when_ready;
      if (exit_committed) {
        this.exit_committed = true;
        this.options.request_exit();
      }
      return {
        request_id: request.request_id,
        result: as_object(
          {
            identity: this.options.presence.identity,
            process_id: process.pid,
            quiescence,
            exit_committed,
          },
          'QuiescenceReceipt',
        ),
        error: null,
      };
    });
  }
  private unconfirmed(
    request_id: string,
    submission_id: string,
    publication: 'unknown' | 'preparing' | 'queued',
  ): IpcResponse {
    return {
      request_id,
      result: null,
      error: null,
      unconfirmed: { request_id, submission_id, publication, acceptance: 'unconfirmed' },
    };
  }
  private receipt_response(request_id: string, receipt: AcceptanceReceipt): IpcResponse {
    const { disposition, result } = receipt;
    // Only this says that the write ended. Another error is about the question.
    const ended = { request_id, receipt: disposition };
    if (disposition === 'uncertain')
      return { ...this.unconfirmed(request_id, receipt.submission_id, 'queued'), ...ended };
    return disposition === 'refused'
      ? { ...ended, result: null, error: (result.error ?? result) as JsonObject }
      : { ...ended, result, error: null };
  }
  stop(options: StopOptions): Promise<void> {
    if (!this.cleanup) {
      this.closed = true;
      let closing: Promise<void>;
      this.cleanup = Promise.resolve().then(async () => {
        await closing;
        while (this.operations.size) await Promise.allSettled([...this.operations]);
        if (this.failures.size)
          throw new AggregateError(
            [...this.failures],
            'Mac IPC work failed before cleanup completed.',
          );
      });
      void this.cleanup.catch(() => {});
      void this.cleanup.then(this.resolve_actual, this.reject_actual);
      closing = this.listener.close();
      this.controller.abort();
    }
    return observe_shutdown(
      this.actual,
      options,
      'Mac IPC work remains unfinished at the shutdown deadline.',
    );
  }
  settled(): Promise<void> {
    return this.actual;
  }
}
