/** Only display state crosses this boundary. Provider credentials stay on the machine. */
import { randomUUID } from 'node:crypto';
import type { BackendRequest, JsonObject } from './wire.generated.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import type {
  BackendInstaller,
  BackendSnapshotServiceContract,
  BackendUpdateResult,
  InstallProgress,
} from '../conversation/snapshot/contracts.ts';
import type { ExecutorCatalogSource } from '../drivers/core/executor.ts';
import {
  SignInReturnUrlRefused,
  SignInUnavailable,
  UnknownSignInSession,
} from '../drivers/core/sign_in.ts';
import { sign_in_json } from '../conversation/snapshot/presentation.ts';
import type { RecordedUsageService, UsageSummaryInput } from '../conversation/usage/contracts.ts';
import type { GitHubMachine } from '../github/machine.ts';
import { GITHUB_CONTROL_KEY } from '../github/contracts.ts';
import { UsageReadError, UsageServiceStopped } from '../conversation/usage/contracts.ts';
export interface BackendRequestOwners {
  readonly signal?: AbortSignal;
  readonly resolve_secret?: (id: string) => Promise<string>;
  readonly updates?: import('./machine/catalog/backend_updates.ts').BackendUpdates;
  readonly snapshots?: Pick<BackendSnapshotServiceContract, 'update_backend'> &
    Partial<BackendInstaller>;
  /** This machine's own transcript scan. Only aggregated buckets leave the machine. */
  readonly recorded_usage?: Pick<RecordedUsageService, 'readSummary'>;
  readonly github?: GitHubMachine;
  readonly install_gh?: (signal?: AbortSignal) => Promise<BackendUpdateResult>;
}
export async function run_backend_request(
  request: BackendRequest,
  source: ExecutorCatalogSource | undefined,
  {
    signal,
    resolve_secret,
    snapshots,
    recorded_usage,
    updates,
    github,
    install_gh,
  }: BackendRequestOwners = {},
): Promise<JsonObject> {
  try {
    if (request.operation === 'read_usage_summary') {
      if (recorded_usage === undefined || request.usage_summary_input === undefined)
        return { error: { status: 503, message: 'This machine cannot read its recorded usage.' } };
      try {
        return JSON.parse(
          JSON.stringify(
            await recorded_usage.readSummary(request.usage_summary_input as UsageSummaryInput),
          ),
        ) as JsonObject;
      } catch (error) {
        if (error instanceof UsageServiceStopped)
          return { error: { status: 503, message: error.message } };
        if (error instanceof UsageReadError || error instanceof RangeError)
          return { error: { status: 422, message: error.message } };
        throw error;
      }
    }
    if (request.operation === 'update_backend') {
      if (snapshots === undefined)
        throw new SignInUnavailable('This machine cannot update providers.');
      const key = parse_backend_instance_id(request.backend_key);
      const perform = (signal?: AbortSignal) => snapshots.update_backend(key, { signal });
      const result =
        updates && signal && request.allow_queue
          ? await updates.start(key, signal, perform)
          : await perform(signal);
      return { ...result };
    }
    if (request.operation === 'install_backend') {
      const key = parse_backend_instance_id(request.backend_key);
      const install_agent = snapshots?.install_backend?.bind(snapshots);
      const perform =
        request.backend_key === GITHUB_CONTROL_KEY
          ? install_gh
          : install_agent &&
            ((signal?: AbortSignal, progress?: (value: InstallProgress | undefined) => void) =>
              install_agent(key, { signal, progress }));
      if (perform === undefined) throw new SignInUnavailable('This machine cannot install agents.');
      // The same job list as updates: the install goes on when the asker leaves, and an install
      // and an update of one agent never run together.
      const result =
        updates && signal
          ? await updates.start(key, signal, perform, request.update_id ?? randomUUID())
          : await perform(signal);
      return { ...result };
    }
    if (request.operation === 'cancel_update') {
      if (!request.update_id || !updates?.cancel(request.backend_key, request.update_id))
        return { error: { status: 409, message: 'That update is no longer waiting.' } };
      return {
        outcome: 'cancelled',
        detail: 'Update cancelled. No files changed.',
        output_tail: '',
      };
    }
    if (request.operation === 'capabilities') {
      const update = updates?.status(request.backend_key, request.update_id);
      const install_failure = updates?.install_failure(request.backend_key);
      return {
        ...(update ? { update: { ...update } } : {}),
        ...(install_failure ? { install_failure } : {}),
        can_sign_in: source?.sign_in !== undefined,
        reports_allowance_usage: source?.allowance_usage !== undefined,
      };
    }
    if (request.operation === 'refresh_usage') {
      // No source means this machine does not run the backend: an absent source, not a confirmed
      // lack of the feature. Keep it an error, as an offline machine and an unknown key stay.
      if (source === undefined)
        return {
          outcome: 'unavailable',
          backend_key: request.backend_key,
          detail: 'This machine does not run this backend.',
          observed_at: null,
          windows: [],
        };
      // A known active backend with no allowance reader confirms that it does not report allowance.
      if (source.allowance_usage === undefined)
        return {
          outcome: 'unsupported',
          backend_key: request.backend_key,
          detail: 'This backend does not report allowance.',
          observed_at: null,
          windows: [],
        };
      return JSON.parse(
        JSON.stringify(await source.allowance_usage.refresh({ signal })),
      ) as JsonObject;
    }
    if (request.backend_key === GITHUB_CONTROL_KEY && github === undefined)
      throw new SignInUnavailable('This machine cannot connect GitHub.');
    switch (request.operation) {
      case 'github_status': {
        const status = await github!.status();
        if (status.gh_installed) {
          updates?.found(GITHUB_CONTROL_KEY);
          return { ...status };
        }
        const failure = updates?.install_failure(GITHUB_CONTROL_KEY);
        return {
          ...status,
          installing_gh: updates?.status(GITHUB_CONTROL_KEY) !== undefined,
          ...(failure === undefined ? {} : { gh_install_failure: failure }),
        };
      }
      case 'github_repositories':
        return {
          repositories: (await github!.repositories()).map((repository) => ({
            ...repository,
          })),
        };
      case 'github_install_git':
        await github!.install_git();
        return {};
      case 'github_use_for_git':
        await github!.use_for_git();
        return {};
    }
    const service = request.backend_key === GITHUB_CONTROL_KEY ? github?.sign_in : source?.sign_in;
    if (service === undefined)
      throw new SignInUnavailable('This backend cannot sign in from Regular Staff.');
    switch (request.operation) {
      case 'sign_in_read': {
        const session = service.read();
        return session === null ? { sign_in: null } : sign_in_json(session);
      }
      case 'sign_in_start':
        return sign_in_json(await service.start());
      case 'sign_in_cancel':
        return sign_in_json(await service.cancel(request.session_id ?? ''));
      case 'sign_in_return_url':
        if (service.submit_return_url === undefined)
          throw new SignInUnavailable('This backend does not accept a return address.');
        if (!request.secret_id || !resolve_secret)
          throw new SignInUnavailable('The sign-in return address is unavailable.');
        return sign_in_json(
          await service.submit_return_url(
            request.session_id ?? '',
            await resolve_secret(request.secret_id),
          ),
        );
      case 'sign_out':
        if (service.sign_out === undefined)
          throw new SignInUnavailable('This backend cannot sign out from Regular Staff.');
        await service.sign_out();
        return { sign_in: null };
    }
  } catch (error) {
    if (error instanceof UnknownSignInSession)
      return { error: { status: 409, message: 'That sign-in is no longer in force.' } };
    if (error instanceof SignInReturnUrlRefused)
      return { error: { status: 422, message: error.message } };
    if (error instanceof SignInUnavailable)
      return { error: { status: 503, message: error.message } };
    throw error;
  }
}
