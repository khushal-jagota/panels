/** Regular Staff leaves this machine. It runs only after the server's order. */
import { unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../../../execution_configuration.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../../../lifecycle/configuration.ts';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { MachineServerLink } from '../../../server_link/machine.ts';
import { create_worker_supervision_runtime } from '../../../worker_supervision/composition.ts';
import { reconcile } from '../../../worker_supervision/inspection.ts';
import { credential_path } from '../../credential_file.ts';
import type { KeptWork } from '../../wire.generated.ts';
import type { ExecutorPaths } from '../configuration.ts';
import { failure_detail } from '../failure_detail.ts';
import { FilesService } from '../files.ts';
import { delete_copy } from '../../../connections/replica/door.ts';
import { OutboxStore } from '../storage/outbox.ts';
import { MachineArtifactSync, artifact_sync_folders } from '../transport/artifact_sync.ts';
import { ExecutorHttpError, says_removed } from '../transport/errors.ts';
import { MachineFileTransport } from '../transport/files.ts';
import { HomeDepartures } from '../transport/home_departure.ts';
import { MachineHttpClient } from '../transport/http.ts';
import { outcomes } from '../login_folders/delete.ts';
import { KeptWorkSearch } from './kept_work.ts';
import { erase_contents, finish_erase, plan_erase } from './erase.ts';
import { LOOK_AGAIN_SECONDS, remove_added_accounts, type AddedAccountsState } from './sign_out.ts';
import { order_removal, removal_order, type RemovalOrder } from './order.ts';

const RETRY_SECONDS = 30;
const NOTHING: KeptWork = { items: [], count: 0 };
const HALF_REMOVED =
  'This machine was already deleting Regular Staff when your home went back to an older copy. Folders are missing, so it does no work. Say that it is gone, then add it again.';

export interface RemovalOptions {
  readonly paths: ExecutorPaths;
  readonly executor_id: string;
  readonly revision: string;
  readonly panels_server_url: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}
/** Removed, or the server knows this machine again, as after the restore of an old backup. */
type RemovalEnd = 'removed' | 'known_again' | 'kept' | 'no_answer' | 'failed';
/** The folder of the order goes before the last steps, so another try takes the order from here. */
export interface RemovalState {
  order?: RemovalOrder;
  /** The machine's key is gone or about to go, so no server can answer any more. */
  finishing?: boolean;
  added_accounts?: AddedAccountsState;
}

/** True when the saved server itself says it now. Null when this answer decides nothing. */
export async function server_confirms_removal(
  client: Pick<MachineHttpClient, 'workspace_states'>,
  signal?: AbortSignal,
): Promise<boolean | null> {
  try {
    await client.workspace_states([], signal);
    return false;
  } catch (error) {
    signal?.throwIfAborted();
    if (says_removed(error)) return true;
    // It got past the credential, so the machine is on the list again.
    if (error instanceof ExecutorHttpError && error.code === 'executor_incarnation_not_current')
      return false;
    return null;
  }
}
/** Returns the exit code. A clean one ends the service for good. */
export async function run_removal(options: RemovalOptions): Promise<number> {
  const controller = new AbortController();
  const interrupt = () =>
    controller.abort(new DOMException('The removal was interrupted.', 'AbortError'));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const state: RemovalState = {};
  try {
    for (;;) {
      let wait = RETRY_SECONDS;
      try {
        const end = await remove_once(options, controller.signal, state);
        if (end === 'known_again') return 1;
        if (end === 'removed') return 0;
        if (end === 'kept' || end === 'failed') wait = LOOK_AGAIN_SECONDS;
      } catch (error) {
        controller.signal.throwIfAborted();
        console.warn('The removal of this machine did not finish:', failure_detail(error));
      }
      await pause(wait * 1000, undefined, { signal: controller.signal });
    }
  } catch (error) {
    if (controller.signal.aborted) return 143;
    throw error;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
}
export async function remove_once(
  options: RemovalOptions,
  signal: AbortSignal,
  state: RemovalState = {},
): Promise<RemovalEnd> {
  const { paths, environment } = options;
  const child_processes = new ChildProcesses();
  const one_shot_children = new OneShotChildren(child_processes);
  const supervision_commands = new OneShotChildren();
  const supervision = create_worker_supervision_runtime({
    one_shot_children: supervision_commands,
  });
  const files = new FilesService();
  const stop_options = { deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS };
  const link = new MachineServerLink(paths.root, options.panels_server_url);
  const client = new MachineHttpClient(
    link.current_url,
    options.executor_id,
    {
      protocol_version: PROTOCOL_VERSION,
      spool_format_version: SPOOL_FORMAT_VERSION,
      application_revision: options.revision,
      executor_incarnation: randomUUID(),
      connection_generation: 0,
    },
    { server_link: link },
  );
  let outbox: OutboxStore | undefined;
  try {
    const { records } = await reconcile(join(paths.run, 'worker-processes'), {
      runtime: supervision,
    });
    const running = records.find((record) => !record.result.complete);
    if (running) throw new Error(`An agent is not proven stopped: ${running.result.reason}`);
    state.order ??= (await removal_order(paths)) ?? undefined;
    const order = state.order;
    if (order === undefined) throw new Error('This machine has no order to remove itself.');
    const erase_options = { paths, environment, child_processes, signal };
    if (state.finishing && order.erasing) {
      await finish_erase(erase_options, order.erasing);
      return 'removed';
    }
    await client.use_saved_credential(credential_path(paths.root));
    const confirmed = await server_confirms_removal(client, signal);
    if (confirmed === null) return 'no_answer';
    if (confirmed === false) {
      if (order.erasing) {
        // Folders are missing here, so this machine can never work again as it is.
        await client.report_kept_work({ ...NOTHING, erase_error: HALF_REMOVED }, signal);
        return 'failed';
      }
      await unlink(paths.removal_order);
      return 'known_again';
    }
    // Before the search, because a machine that keeps work must not keep the logins too.
    delete_copy(paths.root);
    state.added_accounts = await remove_added_accounts(
      {
        ...erase_options,
        panels_server_url: options.panels_server_url,
        worker_supervision: supervision,
      },
      state.added_accounts,
    );
    const { work, problem } = state.added_accounts.left;
    // Read now, because the last deletion takes them too.
    const account_folders = (await outcomes(paths.root)).map(({ account, outcome }) => ({
      ...account,
      outcome,
    }));
    const report = (kept: KeptWork) =>
      client.report_kept_work({ ...kept, account_folders }, signal);
    if (problem !== undefined)
      console.warn('An added account could not leave:', failure_detail(problem));
    if (!order.erasing) {
      outbox = await OutboxStore.open(
        paths.spool,
        {
          monotonic: () => performance.now() / 1000,
          now_ns: () => BigInt(Date.now()) * 1_000_000n,
        },
        stop_options,
        (error) => console.warn('The outbox failed:', failure_detail(error)),
      );
      const store = outbox;
      const transfer = new MachineFileTransport(client, files);
      const sync = (scope: 'ticket' | 'manager') =>
        new MachineArtifactSync({
          ...artifact_sync_folders(paths, scope),
          store,
          files,
          transfer,
          now_ns: () => BigInt(Date.now()) * 1_000_000n,
          warn: console.warn,
        });
      const kept = await new KeptWorkSearch({
        paths,
        home: environment.HOME || homedir(),
        tickets: sync('ticket'),
        managers: sync('manager'),
        departures: new HomeDepartures({
          files,
          transfer,
          list_folder: paths.run,
          departed_folder: paths.departed_homes,
          warn: console.warn,
        }),
        // The home no longer answers this machine.
        deleted_managers: async () => [],
        git: { children: one_shot_children, environment },
        server: () => link.current(),
        in_login_folders: work,
      }).find(signal);
      await report(problem === undefined ? kept : { ...kept, erase_error: erase_failure(problem) });
      if (kept.count) {
        log_kept_work(kept);
        return 'kept';
      }
      if (problem !== undefined) return 'failed';
      await outbox.stop(stop_options);
      await outbox.settled();
      outbox = undefined;
      // The search can take minutes, so the server says it again right before the first deletion.
      if (!(await server_confirms_removal(client, signal))) return 'no_answer';
      state.order = { ...order, erasing: await plan_erase(erase_options) };
      await order_removal(paths, state.order);
    }
    const plan = state.order!.erasing!;
    try {
      if (problem !== undefined) throw problem;
      await erase_contents(erase_options, plan, link.current());
    } catch (error) {
      signal.throwIfAborted();
      console.warn('This machine could not delete everything:', failure_detail(error));
      await report({ ...NOTHING, erase_error: erase_failure(error) });
      return 'failed';
    }
    await report(NOTHING);
    state.finishing = true;
    await finish_erase(erase_options, plan);
    return 'removed';
  } finally {
    child_processes.seal();
    one_shot_children.seal();
    const deadline = { deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS };
    void supervision.close(deadline).catch(() => {});
    await supervision.shutdown_settled;
    supervision_commands.seal();
    await Promise.allSettled([
      client.stop(deadline),
      client.settled(),
      outbox?.stop(deadline),
      outbox?.settled(),
      files.stop(deadline),
      files.settled(),
      child_processes.settled(),
      one_shot_children.settled(),
      supervision_commands.settled(),
    ]);
  }
}
function erase_failure(error: unknown): string {
  const { path, code } = error as NodeJS.ErrnoException;
  if (path && ['EACCES', 'EPERM'].includes(code ?? ''))
    return `This account has no right to delete ${path}.`;
  if (path) return `It cannot delete ${path}.`;
  return error instanceof Error ? error.message : String(error);
}
function log_kept_work({ items, count }: KeptWork): void {
  console.warn(`Regular Staff was removed, but ${count} things are only on this machine:`);
  for (const { path, reason } of items) console.warn(`${path}: ${reason}`);
}
