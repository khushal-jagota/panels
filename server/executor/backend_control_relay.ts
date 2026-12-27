import type { SqliteCommandMailbox } from './home_mailbox.ts';
import type { MachinePresenceService } from './home_presence.ts';
import type { BackendRequest, JsonObject } from './wire.generated.ts';
import { BackendControlSecrets } from './backend_control_secrets.ts';
import {
  BACKEND_CONTROL_LIMIT_SECONDS,
  USAGE_SUMMARY_PRESENCE_CHECK_SECONDS,
} from './configuration.ts';
import { GITHUB_CONTROL_KEY } from '../github/contracts.ts';
import { MACHINE_CODE_OLD } from '../ticket_workspaces/start_failures.ts';
import { HttpError } from '../core/http/errors.ts';
import { ServerLifecycleError, ShutdownDeadlineExceeded } from '../lifecycle/contracts.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import { observe_shutdown } from '../conversation/shutdown.ts';
export interface MachineBackendControls {
  request(request: BackendRequest, options?: { signal?: AbortSignal }): Promise<JsonObject>;
  readonly available: boolean;
  /** The machine's code can install agents. Absent: it cannot. */
  readonly installs?: boolean;
  submit_return_url?(
    target: Pick<BackendRequest, 'backend_key' | 'account_id'>,
    session_id: string,
    return_url: string,
    options?: { signal?: AbortSignal },
  ): Promise<JsonObject>;
}
export class HomeBackendControlRelay implements MachineBackendControls {
  private readonly mailbox: Pick<
    SqliteCommandMailbox,
    'put_backend_request' | 'wait_result' | 'withdraw_waiting'
  >;
  private readonly presence: Pick<
    MachinePresenceService,
    'is_present' | 'supports_backend_controls' | 'takes_accounts'
  >;
  private readonly secrets = new BackendControlSecrets();
  private readonly cancellation = new AbortController();
  private readonly operations = new Set<Promise<JsonObject>>();
  private closing?: Promise<void>;
  constructor(
    mailbox: Pick<SqliteCommandMailbox, 'put_backend_request' | 'wait_result' | 'withdraw_waiting'>,
    presence: Pick<
      MachinePresenceService,
      'is_present' | 'supports_backend_controls' | 'takes_accounts'
    >,
  ) {
    this.mailbox = mailbox;
    this.presence = presence;
  }
  get available(): boolean {
    return (
      !this.cancellation.signal.aborted &&
      this.presence.is_present() &&
      this.presence.supports_backend_controls()
    );
  }
  get installs(): boolean {
    return this.presence.supports_backend_controls('install_backend');
  }
  request(request: BackendRequest, options: { signal?: AbortSignal } = {}): Promise<JsonObject> {
    if (this.cancellation.signal.aborted)
      return Promise.reject(new ServerLifecycleError('Machine backend controls are stopped.'));
    if (!this.available)
      return Promise.reject(new HttpError(503, 'The selected machine is unavailable.'));
    if (
      request.backend_key === GITHUB_CONTROL_KEY &&
      !this.presence.supports_backend_controls('github_status')
    )
      return Promise.reject(new HttpError(503, 'Update machine code before you connect GitHub.'));
    if (!this.presence.supports_backend_controls(request.operation))
      return Promise.reject(
        new HttpError(
          503,
          request.operation === 'read_usage_summary'
            ? 'Update machine code before you read its recorded usage.'
            : request.operation === 'install_backend'
              ? 'Update Regular Staff on this machine before you install an agent.'
              : 'Update machine code before you update a provider CLI.',
        ),
      );
    if (
      request.account_id !== undefined &&
      request.account_id !== request.backend_key &&
      !this.presence.takes_accounts()
    )
      return Promise.reject(new HttpError(503, MACHINE_CODE_OLD));
    const signal =
      options.signal === undefined
        ? this.cancellation.signal
        : AbortSignal.any([options.signal, this.cancellation.signal]);
    const operation = this.invoke(request, signal);
    this.operations.add(operation);
    void operation.then(
      () => this.operations.delete(operation),
      () => this.operations.delete(operation),
    );
    return operation;
  }
  take_secret(id: string): string {
    return this.secrets.take('', id);
  }
  async submit_return_url(
    target: Pick<BackendRequest, 'backend_key' | 'account_id'>,
    session_id: string,
    return_url: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<JsonObject> {
    const secret_id = this.secrets.keep('', return_url);
    try {
      return await this.request(
        { ...target, operation: 'sign_in_return_url', session_id, secret_id },
        options,
      );
    } finally {
      this.secrets.discard(secret_id);
    }
  }
  private async invoke(request: BackendRequest, signal: AbortSignal): Promise<JsonObject> {
    signal.throwIfAborted();
    // Retain the committed command ID even when the HTTP waiter cancels during this put.
    const command = await this.mailbox.put_backend_request(request);
    try {
      signal.throwIfAborted();
      const reads_usage = request.operation === 'read_usage_summary';
      const wait = () =>
        this.mailbox.wait_result(
          command.command_id,
          request.operation === 'update_backend'
            ? null
            : reads_usage
              ? USAGE_SUMMARY_PRESENCE_CHECK_SECONDS
              : BACKEND_CONTROL_LIMIT_SECONDS,
          { signal },
        );
      let result = await wait();
      while (reads_usage && result === null && this.available) result = await wait();
      if (result?.backend_result == null) {
        // 503: taken back before the machine got it. 504: the machine can still run it.
        const taken_back = await this.mailbox.withdraw_waiting(
          command.command_id,
          'delivery_withdrawn',
        );
        throw new HttpError(taken_back ? 503 : 504, 'The selected machine did not answer.');
      }
      const error = result.backend_result.error;
      if (error && typeof error === 'object' && !Array.isArray(error))
        throw new HttpError(
          typeof error.status === 'number' && [409, 422, 503].includes(error.status)
            ? error.status
            : 502,
          typeof error.message === 'string' ? error.message : 'Machine request failed.',
        );
      return result.backend_result;
    } finally {
      await this.mailbox.withdraw_waiting(command.command_id, 'delivery_withdrawn');
    }
  }
  stop(options: StopOptions): Promise<void> {
    if (!this.closing) {
      this.cancellation.abort(new ServerLifecycleError('Machine backend controls stopped.'));
      this.closing = Promise.allSettled([...this.operations]).then(() => {});
    }
    return observe_shutdown(
      this.closing,
      options,
      new ShutdownDeadlineExceeded(['machine backend controls']).message,
      ['machine backend controls'],
    );
  }
  settled(): Promise<void> {
    return this.closing ?? Promise.allSettled([...this.operations]).then(() => {});
  }
}
