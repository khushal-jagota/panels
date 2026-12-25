import { createHash } from 'node:crypto';
import { BackendUpdates } from './backend_updates.ts';
import { VersionWatch } from './version_watch.ts';
import { parse_backend_instance_id } from '../../../drivers/core/identity.ts';
import { run_backend_request } from '../../backend_controls.ts';
import { identity } from '../../../conversation/snapshot/identity.ts';
import { BackendSnapshotService } from '../../../conversation/snapshot/service.ts';
import { SubprocessBackendProbeEnvironment } from '../../../conversation/snapshot/environment.ts';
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
import type { MachineAdapterHost } from '../adapters.ts';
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
  const controllers = new Set<AbortController>(),
    probes = new Set<Promise<unknown>>();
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
        controllers.add(controller);
        const reading = Promise.resolve().then(async () => {
          // Do not pile up stuck processes on repeated refreshes of this tool.
          for (const [failure, key] of failed_cleanup)
            if (key === backend) await retry(failure, key);
          controller.signal.throwIfAborted();
          return read(controller.signal);
        });
        probes.add(reading);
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
  const read_login = async (
    instance_id: BackendInstanceId,
    signal: AbortSignal,
  ): Promise<SignInReading> => {
    // The read that holds the card can end without an answer. Its older card says nothing here.
    const card: BackendSnapshot = await snapshots.snapshot(instance_id, {
      refresh: true,
      after_change: true,
      signal,
    });
    const identity = card.identity;
    return {
      status: identity?.status ?? 'unknown',
      account_label: identity?.account_label ?? null,
    };
  };
  const sources = options.host.drivers.map((driver) => {
    const source = driver.executor.catalog(driver.host, custody(driver.instance_id));
    const engine =
      driver.manifest.sign_in === undefined && driver.manifest.sign_out === undefined
        ? null
        : new SignInEngine({
            label: built_in_driver_of(driver.instance_id)?.client.label ?? driver.driver_kind,
            manifest: driver.manifest,
            sign_in_environment: driver.executor.sign_in_environment,
            environment: driver.host.environment,
            home: driver.host.home,
            executable: () => driver.host.executable,
            executable_stamp: () => {
              const path = environment.real_path(driver.host.executable);
              return JSON.stringify([path, environment.modified_time_ms?.(path)]);
            },
            child_processes: options.child_processes,
            read_login: (signal) => read_login(driver.instance_id, signal),
          });
    return {
      instance_id: driver.instance_id,
      // Reusing the same driver ID after changing its private home must not reuse its old list.
      profile_key: createHash('sha256')
        .update(
          JSON.stringify([
            driver.host.environment.HOME,
            driver.host.home,
            driver.host.environment.XDG_DATA_HOME,
            driver.manifest.home && driver.host.environment[driver.manifest.home.environment_name],
          ]),
        )
        .digest('hex'),
      executable_name: driver.manifest.executable.name,
      home: driver.manifest.home,
      account_install: driver.manifest.account_install,
      source: without_sign_in_of_home(with_sign_in(source, driver.manifest, engine), driver.host),
      engine,
    };
  });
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
  const snapshots = new BackendSnapshotService({
    write_when_idle: updates?.write_when_idle.bind(updates),
    observed: (source, card) => {
      if (card.installed) updates?.found(source.instance_id);
      versions?.observe(source, card, (path) => environment.real_path(path));
    },
    environment,
    now: options.now,
    machine_catalog: true,
    sources: sources.map(
      ({ instance_id, profile_key, executable_name, home, account_install, source }) => ({
        instance_id,
        profile_key,
        executable_name,
        home,
        account_install,
        status: source.status,
      }),
    ),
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
    backend_request: (request, signal) =>
      run_backend_request(
        request,
        sources.find(({ instance_id }) => instance_id === request.backend_key)?.source,
        {
          signal,
          resolve_secret: options.resolve_backend_secret,
          snapshots,
          updates,
          recorded_usage: options.recorded_usage,
          github: options.github,
          install_gh: (stop) => install_gh(environment, stop),
        },
      ),
    backend_ids: sources.map(({ instance_id }) => instance_id),
    on_failure: options.on_failure,
    async cancel_sources(reason) {
      for (const controller of controllers) controller.abort(reason);
      const cancels = sources.map(({ instance_id, source }) =>
        release(instance_id, () => source.cancel?.(reason)),
      );
      const cleanup = await Promise.allSettled([...cancels, ...probes]);
      for (const result of cleanup.slice(0, cancels.length))
        if (result.status === 'rejected') throw result.reason;
    },
    async stop_sources(stop_options) {
      source_stop_options ??= stop_options;
      closed = true;
      const reason = new DOMException('Mac catalogs stopped.', 'AbortError');
      for (const controller of controllers) controller.abort(reason);
      // Retry failed native closes before joining the barrier, since its wait depends on that
      // retry.
      environment_stop ??= Promise.allSettled([
        Promise.resolve().then(() => environment.shutdown?.()),
      ]);
      const shutdowns = [
        updates?.settled(),
        versions?.stop(),
        ...sources.map(({ instance_id, source }) =>
          release(instance_id, () => source.shutdown?.()),
        ),
        ...sources.map(({ engine }) =>
          Promise.resolve().then(() => engine?.shutdown(stop_options)),
        ),
        Promise.resolve().then(() => options.recorded_usage?.stop(stop_options)),
      ];
      const cleanup = await Promise.allSettled([...shutdowns, ...probes]);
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
  manifest: Pick<DriverManifest, 'sign_in' | 'status_recipe'>,
  engine: SignInEngine | null,
): ExecutorCatalogSource {
  if (engine === null) return source;
  const recipe = manifest.sign_in;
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
  const { sign_out } = engine;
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
      };
    },
  };
}
