import { createHash } from 'node:crypto';
import { BackendUpdates } from './backend_updates.ts';
import { VersionWatch } from './version_watch.ts';
import { parse_backend_instance_id } from '../../../drivers/core/identity.ts';
import { run_backend_request } from '../../backend_controls.ts';
import { identity } from '../../../conversation/snapshot/identity.ts';
import { BackendSnapshotService } from '../../../conversation/snapshot/service.ts';
import { SubprocessBackendProbeEnvironment } from '../../../conversation/snapshot/environment.ts';
import { model_read_facts } from '../../../conversation/snapshot/contracts.ts';
import type {
  BackendProbeEnvironment,
  BackendSnapshot,
} from '../../../conversation/snapshot/contracts.ts';
import {
  ModelCatalogCleanupFailed,
  ModelProbeUnavailable,
} from '../../../conversation/backends/catalog_cleanup.ts';
import type { ExecutorCatalogCustody } from '../../../drivers/core/executor.ts';
import type { OwnedChildProcesses, OwnedOneShotChildren } from '../../../lifecycle/contracts.ts';
import type { StopOptions } from '../../../lifecycle/contracts.ts';
import type { MachineAdapterHost, MachineDriver } from '../adapters.ts';
import { NotSignedInHere } from '../login_folders/index.ts';
import type { AddedAccount as LeavingAccount } from '../login_folders/index.ts';
import type { SignOutResult } from '../login_folders/sign_out.ts';
import { BackendSpawnFailed } from '../../../conversation/backends/contracts.ts';
import type { BackendRequest, JsonObject } from '../../wire.generated.ts';
import { MachineCatalog } from './index.ts';
import { constants } from 'node:os';
import { built_in_driver_of } from '../../../drivers/built_in_manifests.ts';
import type { BackendInstanceId } from '../../../drivers/core/identity.ts';
import type { DriverManifest } from '../../../drivers/core/manifest.ts';
import type { DriverSignInController } from '../../../drivers/core/sign_in.ts';
import type { ExecutorCatalogSource, ExecutorDriverHost } from '../../../drivers/core/executor.ts';
import { SignInEngine, type SignInReading } from '../../../drivers/sign_in/engine.ts';
import { GITHUB_CONTROL_KEY } from '../../../github/contracts.ts';
import { install_gh } from '../../../github/install.ts';
import type { GitHubMachine } from '../../../github/machine.ts';
import type { UsageService } from '../../../conversation/usage/UsageService.ts';
/** Installs, updates and recorded usage belong to the whole program. */
const ACCOUNT_OPERATIONS: ReadonlySet<BackendRequest['operation']> = new Set([
  'capabilities',
  'refresh_usage',
  'sign_in_read',
  'sign_in_start',
  'sign_in_cancel',
  'sign_in_return_url',
  'sign_out',
]);
export function create_machine_catalog(options: {
  readonly host: MachineAdapterHost;
  readonly backend_launch_guard?: import('../runner/backend_launch_guard.ts').BackendLaunchGuard;
  readonly version_changed?: (key: BackendInstanceId, signal: AbortSignal) => Promise<void>;
  readonly resolve_backend_secret?: (id: string) => Promise<string>;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
  readonly on_failure: (error: Error) => void;
  readonly environment?: BackendProbeEnvironment;
  readonly now?: () => Date;
  readonly recorded_usage?: UsageService;
  readonly github?: GitHubMachine;
}): MachineCatalog {
  const environment =
    options.environment ??
    new SubprocessBackendProbeEnvironment(
      options.one_shot_children,
      options.host.environment,
      options.host.executable_path,
    );
  void environment
    .remove_install_leftovers?.()
    .catch(() => console.warn('Could not remove what an unfinished agent install left.'));
  const failed_cleanup = new Map<ModelCatalogCleanupFailed, string>();
  let environment_stop: Promise<PromiseSettledResult<void | undefined>[]> | undefined;
  let source_stop_options: StopOptions | undefined;
  /** Each open probe with the key of its source. */
  const controllers = new Map<AbortController, string>(),
    probes = new Map<Promise<unknown>, string>();
  let closed = false;
  // Only log the stage and system code. Provider errors can contain private output.
  function warn(backend: string, error: unknown) {
    const errors = error instanceof ModelCatalogCleanupFailed ? error.cleanup_errors : [error];
    for (const cause of errors) {
      const code = (cause as NodeJS.ErrnoException | null)?.code;
      const known =
        code === 'SIGKILL_EXIT_TIMEOUT' ||
        code === 'SDK_READ_TIMEOUT' ||
        (typeof code === 'string' && Object.hasOwn(constants.errno, code));
      console.warn('Model probe cleanup failed', backend, known ? code : 'close');
    }
  }
  function retain(backend: string, error: ModelCatalogCleanupFailed) {
    if (!failed_cleanup.has(error)) {
      failed_cleanup.set(error, backend);
      warn(backend, error);
    }
    return new ModelProbeUnavailable('Model probe cleanup failed.');
  }
  async function retry(failure: ModelCatalogCleanupFailed, backend: string) {
    try {
      await failure.retry_cleanup();
      failed_cleanup.delete(failure);
    } catch (error) {
      warn(backend, error);
      throw failure;
    }
  }
  function custody(backend: string): ExecutorCatalogCustody {
    return {
      async probe(read) {
        if (closed) throw new DOMException('Mac catalogs stopped.', 'AbortError');
        const controller = new AbortController();
        controllers.set(controller, backend);
        const reading = Promise.resolve().then(async () => {
          // Do not pile up stuck processes on repeated refreshes of this tool.
          for (const [failure, key] of failed_cleanup)
            if (key === backend) await retry(failure, key);
          controller.signal.throwIfAborted();
          return read(controller.signal);
        });
        probes.set(reading, backend);
        try {
          return await reading;
        } catch (error) {
          if (error instanceof ModelCatalogCleanupFailed) throw retain(backend, error);
          throw error;
        } finally {
          probes.delete(reading);
          controllers.delete(controller);
        }
      },
      retain: (error) => retain(backend, error),
      log(error) {
        if (error instanceof ModelCatalogCleanupFailed) retain(backend, error);
        else catalog.resource_failure(error);
      },
      stop_options: () => source_stop_options,
    };
  }
  /** One program with one account. `cards` reads the card of that same account. */
  function program_source(
    driver: MachineDriver,
    key: string,
    probes: BackendProbeEnvironment,
    cards: () => BackendSnapshotService,
    account_id: string = driver.instance_id,
  ) {
    const { host, manifest, instance_id } = driver;
    const read_login = async (
      signal: AbortSignal,
      model_prefix?: string,
    ): Promise<SignInReading> => {
      // The read that holds the card can end without an answer. Its older card says nothing here.
      catalog.cancel_reads(instance_id, account_id);
      const card: BackendSnapshot = await cards().snapshot(instance_id, {
        refresh: true,
        after_change: true,
        signal,
      });
      const identity = card.identity;
      if (
        !identity &&
        model_prefix &&
        card.available_models.some(
          ({ model_id }) =>
            model_id.startsWith(model_prefix) && !card[model_read_facts]?.unread.has(model_id),
        )
      )
        return { status: 'authenticated', account_label: null };
      return {
        status: identity?.status ?? 'unknown',
        account_label: identity?.account_label ?? null,
      };
    };
    const source = driver.executor.catalog(host, custody(key));
    const engine =
      manifest.sign_in === undefined && manifest.sign_out === undefined
        ? null
        : new SignInEngine({
            label: built_in_driver_of(instance_id)?.client.label ?? driver.driver_kind,
            manifest,
            sign_in_environment: driver.executor.sign_in_environment,
            saved_logins: driver.executor.saved_logins,
            environment: host.environment,
            home: host.home,
            executable: () => host.executable,
            executable_stamp: () => {
              const path = probes.real_path(host.executable);
              return JSON.stringify([path, probes.modified_time_ms?.(path)]);
            },
            child_processes: options.child_processes,
            before_sign_out: async () => driver.executor.stop_leftover?.(host),
            read_login,
          });
    return {
      key,
      instance_id,
      // Reusing the same driver ID after changing its private home must not reuse its old list.
      profile_key: createHash('sha256')
        .update(
          JSON.stringify([
            host.environment.HOME,
            host.home,
            host.environment.XDG_DATA_HOME,
            manifest.home && host.environment[manifest.home.environment_name],
          ]),
        )
        .digest('hex'),
      executable_name: manifest.executable.name,
      home: manifest.home,
      account_install: manifest.account_install,
      source: without_sign_in_of_home(with_sign_in(source, manifest, engine), host),
      engine,
    };
  }
  type ProgramSource = ReturnType<typeof program_source>;
  const card_source = ({
    instance_id,
    profile_key,
    executable_name,
    home,
    account_install,
    source,
  }: ProgramSource) => ({
    instance_id,
    profile_key,
    executable_name,
    home,
    account_install,
    status: source.status,
  });
  const sources = options.host.drivers.map((driver) =>
    program_source(driver, driver.instance_id, environment, () => snapshots),
  );
  interface AddedAccount {
    readonly program: ProgramSource;
    readonly cards: BackendSnapshotService;
    readonly probes: BackendProbeEnvironment;
  }
  const account_key = (backend: string, account_id: string) => `${backend}/${account_id}`;
  /** Made at the first request that names the account. */
  const added = new Map<string, AddedAccount>();
  const all_sources = () => [...sources, ...[...added.values()].map(({ program }) => program)];
  function added_account(backend: string, account_id: string, create: boolean): AddedAccount {
    const driver = options.host.account(backend, account_id, { create });
    const key = account_key(backend, account_id);
    return added.get(key) ?? make_account(driver, key, account_id);
  }
  function make_account(driver: MachineDriver, key: string, account_id: string): AddedAccount {
    if (closed) throw new DOMException('Mac catalogs stopped.', 'AbortError');
    // The status commands of a program run with the environment of the account too.
    const probes =
      options.environment ??
      new SubprocessBackendProbeEnvironment(
        options.one_shot_children,
        driver.host.environment,
        options.host.executable_path,
      );
    const program = program_source(driver, key, probes, () => cards, account_id);
    const cards: BackendSnapshotService = new BackendSnapshotService({
      environment: probes,
      now: options.now,
      machine_catalog: true,
      sources: [card_source(program)],
    });
    const account = { program, cards, probes };
    added.set(key, account);
    return account;
  }
  /** Ends each process of the account, and forgets it. It throws if one did not end. */
  async function end_account(key: string): Promise<void> {
    const account = added.get(key);
    if (account === undefined) return;
    const reason = new DOMException('The account was removed.', 'AbortError');
    for (const [controller, of_key] of controllers) if (of_key === key) controller.abort(reason);
    const { program, probes: own_probes } = account;
    await release(key, () => program.source.shutdown?.());
    await program.engine?.shutdown();
    if (own_probes !== options.environment) await own_probes.end?.();
    await Promise.allSettled(
      [...probes].flatMap(([probe, of_key]) => (of_key === key ? [probe] : [])),
    );
    for (const [failure, of_key] of failed_cleanup) if (of_key === key) await retry(failure, key);
    added.delete(key);
  }
  /** It failed when the program could not sign out and does not say that nobody is signed in. */
  async function sign_out_account(account: LeavingAccount): Promise<SignOutResult> {
    const key = account_key(account.program, account.account_id);
    await end_account(key);
    // This looks for a link in the path, so nothing may wait between it and the sign-out.
    const driver = options.host.account_to_sign_out(account);
    if (driver === null) return 'give_up';
    const { program } = make_account(driver, key, account.account_id);
    try {
      const how = await program.source.sign_in!.sign_out_for_removal!();
      // The login is gone here, so another try can tell the provider nothing.
      return how === 'confirmed' ? 'signed_out' : 'give_up';
    } catch (error) {
      if (closed) throw error;
      // The message of the program can name the person.
      console.warn('The sign-out of a removed account failed', account.program);
      return driver.manifest.removal_sign_out?.ends === 'every_login' ? 'failed' : 'give_up';
    } finally {
      await end_account(key);
    }
  }
  const is_added = (backend: string, account_id: string | undefined): account_id is string =>
    account_id !== undefined && account_id !== backend;
  function requested_source({
    backend_key,
    account_id,
    operation,
  }: BackendRequest): ExecutorCatalogSource | undefined {
    const first = sources.find(({ instance_id }) => instance_id === backend_key)?.source;
    if (!is_added(backend_key, account_id) || !ACCOUNT_OPERATIONS.has(operation)) return first;
    try {
      return added_account(backend_key, account_id, operation === 'sign_in_start').program.source;
    } catch (error) {
      // What the program can do does not depend on the login, and the sign-in needs that answer.
      if (error instanceof NotSignedInHere && operation === 'capabilities') return first;
      throw error;
    }
  }
  async function backend_request(
    request: BackendRequest,
    signal: AbortSignal,
  ): Promise<JsonObject> {
    let source;
    try {
      source = requested_source(request);
    } catch (error) {
      if (!(error instanceof BackendSpawnFailed)) throw error;
      if (error instanceof NotSignedInHere && request.operation === 'sign_in_read')
        return { sign_in: null };
      return { error: { status: 503, message: error.message } };
    }
    return run_backend_request(request, source, {
      signal,
      resolve_secret: options.resolve_backend_secret,
      snapshots,
      updates,
      recorded_usage: options.recorded_usage,
      github: options.github,
      install_gh: (stop) => install_gh(environment, stop),
    });
  }
  const changed = options.version_changed;
  const versions: VersionWatch | undefined = changed
    ? new VersionWatch(async (key, signal) => {
        if (await snapshots.version_changed(key, signal)) await changed(key, signal);
      })
    : undefined;
  const guard = options.backend_launch_guard;
  for (const { instance_id, executable_name, source } of sources)
    guard?.register(instance_id, () => {
      const file = source.status.local_executable ?? environment.executable_path(executable_name);
      return file && environment.real_path(file);
    });
  const updates = guard
    ? new BackendUpdates(guard, async (key, signal) => {
        if (key !== GITHUB_CONTROL_KEY) await changed?.(key, signal);
      })
    : undefined;
  const snapshots: BackendSnapshotService = new BackendSnapshotService({
    write_when_idle: updates?.write_when_idle.bind(updates),
    observed: (source, card) => {
      if (card.installed) updates?.found(source.instance_id);
      versions?.observe(source, card, (path) => environment.real_path(path));
    },
    environment,
    now: options.now,
    machine_catalog: true,
    sources: sources.map(card_source),
  });
  async function release(backend: string, action: () => Promise<void> | undefined) {
    try {
      await action();
    } catch (error) {
      if (!(error instanceof ModelCatalogCleanupFailed)) throw error;
      retain(backend, error);
    }
  }
  const catalog = new MachineCatalog({
    launched: (backend) => versions?.schedule(parse_backend_instance_id(backend)),
    snapshots,
    account_snapshots(backend, account_id) {
      if (!is_added(backend, account_id)) return snapshots;
      try {
        return added_account(backend, account_id, false).cards;
      } catch (error) {
        if (error instanceof BackendSpawnFailed)
          throw new ModelProbeUnavailable(error.message, { cause: error });
        throw error;
      }
    },
    backend_request,
    async end_account(account) {
      await end_account(account_key(account.program, account.account_id));
      await options.host.stop_leftover(account);
    },
    sign_out_account,
    backend_ids: sources.map(({ instance_id }) => instance_id),
    on_failure: options.on_failure,
    async cancel_sources(reason) {
      for (const controller of controllers.keys()) controller.abort(reason);
      const cancels = all_sources().map(({ key, source }) =>
        release(key, () => source.cancel?.(reason)),
      );
      const cleanup = await Promise.allSettled([...cancels, ...probes.keys()]);
      for (const result of cleanup.slice(0, cancels.length))
        if (result.status === 'rejected') throw result.reason;
    },
    async stop_sources(stop_options) {
      source_stop_options ??= stop_options;
      closed = true;
      const reason = new DOMException('Mac catalogs stopped.', 'AbortError');
      for (const controller of controllers.keys()) controller.abort(reason);
      // Retry failed native closes before joining the barrier, since its wait depends on that
      // retry.
      environment_stop ??= Promise.allSettled([
        ...[environment, ...[...added.values()].map(({ probes }) => probes)].map((probes) =>
          Promise.resolve().then(() => probes.shutdown?.()),
        ),
      ]);
      const shutdowns = [
        updates?.settled(),
        versions?.stop(),
        ...all_sources().map(({ key, source }) => release(key, () => source.shutdown?.())),
        ...all_sources().map(({ engine }) =>
          Promise.resolve().then(() => engine?.shutdown(stop_options)),
        ),
        Promise.resolve().then(() => options.recorded_usage?.stop(stop_options)),
      ];
      const cleanup = await Promise.allSettled([...shutdowns, ...probes.keys()]);
      // A probe never shuts the host down. The host still joins actual child lifetimes.
      await Promise.allSettled([...failed_cleanup].map(([failure, key]) => retry(failure, key)));
      const errors = [...(await environment_stop), ...cleanup.slice(0, shutdowns.length)].flatMap(
        (result) => (result.status === 'rejected' ? [result.reason] : []),
      );
      if (errors.length) throw new AggregateError(errors, 'Machine catalog shutdown failed.');
    },
  });
  return catalog;
}

/**
 * The source's sign-in, from the one engine when the manifest declares a recipe. A driver with
 * its own sign-in (Codex's app-server) keeps it, and takes its sign-out from the engine.
 */
/** Nobody signs in on a machine that uses the sign-ins of the home. The home can change that later. */
const without_sign_in_of_home = (
  source: ExecutorCatalogSource,
  host: Pick<ExecutorDriverHost, 'home_sign_in'>,
): ExecutorCatalogSource => ({
  ...source,
  get sign_in(): DriverSignInController | undefined {
    return host.home_sign_in === undefined ? source.sign_in : undefined;
  },
});
function with_sign_in(
  source: ExecutorCatalogSource,
  manifest: Pick<DriverManifest, 'sign_in' | 'sign_out' | 'status_recipe'>,
  engine: SignInEngine | null,
): ExecutorCatalogSource {
  if (engine === null) return source;
  const recipe = manifest.sign_in;
  const keeps_other_providers =
    manifest.sign_out?.kind === 'command' && manifest.sign_out.keeps_other_providers;
  if (
    recipe &&
    !manifest.status_recipe.identity_arguments &&
    !(recipe.kind === 'command' && recipe.keeps_running)
  ) {
    // A completed but unverified attempt changes the scope of the next read.
    // It does not contribute login evidence. A direct provider answer always wins.
    const status = source.status;
    return {
      ...source,
      sign_in: engine,
      status: {
        ...status,
        freshness_key: (now) =>
          JSON.stringify([status.freshness_key?.(now), engine.command_login()]),
        async probe(context) {
          const login = engine.command_login();
          const card = await status.probe(context);
          if (!login || login.status === 'unknown' || !card.installed) return card;
          if (
            card.identity &&
            (card.identity.status !== 'unknown' || login.status !== 'unauthenticated')
          )
            return card;
          if (
            login.status === 'unauthenticated' &&
            keeps_other_providers &&
            card.available_models.length
          )
            return card;
          return {
            ...card,
            identity: identity(login.status),
            login_good_at: login.at,
            login_failed: false,
          };
        },
      },
    };
  }
  if (manifest.sign_in !== undefined) return { ...source, sign_in: engine };
  const { sign_out, sign_out_for_removal } = engine;
  if (source.sign_in === undefined || sign_out === undefined) return source;
  return {
    ...source,
    // The home can take over the sign-in later, so each use asks the source again.
    get sign_in(): DriverSignInController | undefined {
      const own = source.sign_in;
      if (own === undefined) return undefined;
      return {
        read: () => own.read(),
        start: () => own.start(),
        cancel: (session_id) => own.cancel(session_id),
        ...(own.submit_return_url
          ? { submit_return_url: (id: string, text: string) => own.submit_return_url!(id, text) }
          : {}),
        sign_out,
        sign_out_for_removal,
      };
    },
  };
}
