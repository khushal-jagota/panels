import { dirname, join } from 'node:path';
import { list_all_machines } from '../machines/data.ts';
import { read_presence } from '../executor/home_presence_store.ts';
import { judge_presence } from '../executor/logic/presence.ts';
import { now_ms } from '../executor/clock.ts';
import { executor_platform } from '../machines/executor_credentials.ts';
import { ORIGINAL_MAC_MACHINE_ID } from '../execution_identity.ts';
import { with_installer_lock } from './write_admission.ts';
import { notify_update_failure } from './updates/failure_notice.ts';
import type { UpdateAttempt } from './updates/contracts.ts';
import { HOST } from '../core/config.ts';
import { observe_shutdown } from '../conversation/shutdown.ts';
import { ShutdownDeadlineExceeded } from '../lifecycle/contracts.ts';
import type { TestCompositionContext } from '../core/start.ts';
import type { EnvironmentRuntime } from './contracts.ts';
import { expand_path, resolved_path } from './paths.ts';
import type { InstallerOperations, ReleaseStaging, UpdateProvider } from './updates/contracts.ts';
import { FileUpdateAttemptStore, attempt_path } from './updates/attempts.ts';
import { UpdateService, installed_update_root } from './updates/service.ts';
import { create_update_routes } from './updates/routes.ts';
import { create_release_page_files, read_release_page } from './updates/release_page.ts';
import type {
  MachineUpdateComposition,
  MachineUpdateCompositionContext,
  MachineUpdateServiceContract,
} from './updates/machine/contracts.ts';
import { load_metrics_config, store_path } from './vps_metrics/configuration.ts';
import { MetricsRuntime } from './vps_metrics/runtime.ts';
import type { CollectorFactory } from './vps_metrics/sampler/contracts.ts';
import { create_metrics_routes, machine_event_routes } from './vps_metrics/routes.ts';
import { create_server_move } from '../server_move/composition.ts';
import { home_machine_id } from '../machines/home.ts';
import { FolderMove, type FolderMoveOperations } from './folder_move.ts';
import type { ServerPackageSource } from '../server_move/packages/cache.ts';

const FOLDER_MOVE_CHECK_MILLISECONDS = 1000;
export interface EnvironmentOperations {
  app_root: string;
  service_unit: string | null;
  provider(): UpdateProvider | null;
  ensure_home_machine?(root: string, unit: string, revision: string): Promise<void>;
  /** Moves a home with the names of an earlier install to the newest ones. */
  folder_move?(root: string, unit: string, revision: string): Promise<FolderMoveOperations>;
  staging: ReleaseStaging;
  installer: InstallerOperations;
  create_machine(context: MachineUpdateCompositionContext): MachineUpdateComposition;
  collector: CollectorFactory | null;
  server_packages?(): ServerPackageSource | null;
}
export interface ComposedEnvironmentRuntime extends EnvironmentRuntime {
  readonly machine_updates: MachineUpdateServiceContract;
}
export async function createEnvironmentRuntime(
  context: TestCompositionContext,
  operations: EnvironmentOperations,
): Promise<ComposedEnvironmentRuntime> {
  const { config, changes } = context;
  const database = await resolved_path(config.db_path);
  const data_directory = dirname(database);
  const { write_admission } = context;
  const current_root = dirname(data_directory);
  const installed = await installed_update_root(
    config.app_sha,
    operations.app_root,
    database,
    operations.service_unit,
  );
  const metrics = new MetricsRuntime({
    path: await store_path(database),
    config: load_metrics_config(),
    collector: config.test_mode ? null : operations.collector,
  });
  const attempts = new FileUpdateAttemptStore(attempt_path(data_directory), () => changes.emit());
  if (installed && operations.service_unit && operations.ensure_home_machine) {
    const attempt = attempts.read();
    if (
      attempt?.to_sha === config.app_sha &&
      (attempt.state === 'installing' || attempt.state === 'done')
    )
      await operations.ensure_home_machine(installed, operations.service_unit, attempt.to_sha);
  }
  const first_attempt = attempts.read();
  const folder_operations =
    installed !== null && operations.service_unit && config.app_sha && operations.folder_move
      ? await operations.folder_move(installed, operations.service_unit, config.app_sha)
      : null;
  const provider = installed === null ? null : operations.provider();
  const move = create_server_move({
    config,
    database: context.database,
    data_directory,
    database_path: database,
    rest_connections: async () => await context.connections?.rest(),
    write_admission,
    update_running: () => {
      const attempt = attempts.read();
      return (
        (attempt !== null && attempt.state !== 'done' && attempt.state !== 'failed') ||
        write_admission.writes_closed ||
        write_admission.installer_active(attempt?.attempt_id ?? '')
      );
    },
    children: context.one_shot_children,
    package_source: config.test_mode ? null : (operations.server_packages?.() ?? null),
    emit_change: () => changes.emit(),
  });
  let updates: UpdateService;
  const folder_move =
    folder_operations &&
    new FolderMove({
      operations: folder_operations,
      after_update:
        first_attempt?.to_sha === config.app_sha && first_attempt?.state === 'installing',
      home_machine_id: context.database.read(home_machine_id),
      write_admission,
      may_start: () => {
        const attempt = attempts.read();
        if (
          attempt?.state !== 'done' ||
          write_admission.writes_closed ||
          move.coordinator.holds_work() ||
          write_admission.installer_active(attempt.attempt_id)
        )
          return 'wait';
        // The next start of the home does not know any more who was signed in.
        updates.sign_ins.save();
        return machine_updates.service.home_may_stop();
      },
      emit_change: () => changes.emit(),
    });
  const machine_updates: MachineUpdateComposition = operations.create_machine({
    root: join(data_directory, 'mac-updates'),
    // After a failed update, the previous version reads the records of Mac 1 at this place.
    machine_id: ORIGINAL_MAC_MACHINE_ID,
    platform_for: (machine_id) =>
      context.database.read((sql) => executor_platform(sql, machine_id)),
    machines: () =>
      context.database.read((sql) =>
        list_all_machines(sql)
          .filter((machine) =>
            Boolean(
              sql.get('SELECT 1 FROM machine_executor_credentials WHERE machine_id=?', [
                machine.machine_id,
              ]),
            ),
          )
          .map((machine) => {
            const presence = read_presence(sql, machine.machine_id);
            return {
              machine_id: machine.machine_id,
              is_home: machine.is_home,
              name: machine.name,
              platform: executor_platform(sql, machine.machine_id),
              present: judge_presence(presence, now_ms()).presence === 'present',
              identity: presence?.identity ?? null,
            };
          }),
      ),
    attempts,
    provider,
    current_app_sha: config.app_sha,
    child_processes: context.child_processes,
    signal: context.one_shot_children.signal,
    ready_release: () => updates.ready_release(),
    home_moves: () => folder_move?.moves ?? false,
    emit_change: () => changes.emit(),
  });
  updates = new UpdateService({
    backends: context.backendServices,
    provider,
    attempts,
    runtime: {
      database: context.database,
      conversation: () => context.conversationSystem ?? null,
      assert_database_owned: context.require_runtime_ownership,
    },
    changes,
    current_root,
    database,
    backup_directory: await resolved_path(config.backup_dir),
    current_app_sha: config.app_sha,
    health_url: `http://${HOST}:${config.port}/api/health`,
    service_unit: operations.service_unit ?? '',
    staging: operations.staging,
    installer: operations.installer,
    machine_updates: machine_updates.operations,
    write_admission,
    install_refusal: () =>
      move.coordinator.update_refusal() ??
      (folder_move?.deadline
        ? 'Regular Staff still finishes the last update. Try again in a few minutes.'
        : null),
    unfinished_until: () => folder_move?.deadline ?? null,
    // A test-mode server must never instantiate a provider transport.
    ...(config.test_mode
      ? {}
      : {
          notify_failure: (attempt: UpdateAttempt) =>
            void notify_update_failure(context.database, config, attempt).catch((error: unknown) =>
              console.error('The update failure push did not send', error),
            ),
        }),
  });
  let folder_timer: NodeJS.Timeout | undefined;
  let starting: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let actual_stop: Promise<void> | undefined;
  return {
    machine_updates: machine_updates.service,
    async recover_update_pause() {
      if (!write_admission.writes_closed || write_admission.reason !== 'update') return;
      const generation = write_admission.generation;
      const attempt_id = attempts.read()?.attempt_id ?? '';
      await updates.observe_installer(attempt_id);
      if (updates.owns_preparation(attempt_id)) return;
      await with_installer_lock(data_directory, null, async () => {
        if (updates.owns_preparation(attempt_id)) return;
        const released = await updates.recover_orphaned_attempt(attempt_id, generation);
        if (released !== null) write_admission.remove(released);
      });
    },
    waiting_screens_root: () => updates.ready_screens_root(),
    executor_routes: [move.executor_routes, machine_event_routes(metrics, context)],
    server_move_notice: (machine_id) => move.coordinator.notice(machine_id),
    exclude_home_moves: (homes_collected) => {
      move.coordinator.homes_collected = homes_collected;
      return move.coordinator;
    },
    areas: [
      {
        prefix: '/api',
        routes: create_update_routes(
          updates,
          read_release_page(operations.app_root),
          folder_operations?.kept,
        ),
      },
      { prefix: '', routes: create_release_page_files(operations.app_root) },
      { prefix: '/api', routes: move.owner_routes },
      { prefix: '/api', routes: create_metrics_routes(metrics) },
    ],
    stream_close_sink: (record) => metrics.record_stream_close(record),
    before_worker_readiness_poll: () => {
      const updating = updates.poll();
      return move.coordinator.holds_work() || updating;
    },
    start() {
      if (starting) return starting;
      if (closing) return Promise.reject(new Error('Environment runtime is shut down'));
      starting = Promise.resolve().then(async () => {
        if (closing) return;
        await metrics.start();
        if (closing) return;
        updates.start();
        if (folder_move === null) return;
        let checking = false;
        folder_timer = setInterval(() => {
          if (checking) return;
          checking = true;
          void folder_move
            .advance()
            .then((goes_on) => {
              if (!goes_on) clearInterval(folder_timer);
            })
            .catch((error: unknown) => console.error('The move of the home was not read', error))
            .finally(() => {
              checking = false;
            });
        }, FOLDER_MOVE_CHECK_MILLISECONDS).unref();
      });
      return starting;
    },
    close(options) {
      if (closing) return closing;
      const drains: Promise<unknown>[] = [];
      actual_stop = Promise.resolve().then(async () => {
        const actuals = [
          () => metrics.settled(),
          () => updates.settled(),
          () => machine_updates.service.settled(),
          () => move.coordinator.settled(),
        ];
        for (const actual of actuals) {
          try {
            drains.push(Promise.resolve(actual()));
          } catch (error) {
            drains.push(Promise.reject(error));
          }
        }
        if (starting) drains.push(starting.catch(() => {}));
        const results = await Promise.allSettled(drains);
        const failures = results.filter((result) => result.status === 'rejected');
        if (failures.length)
          throw new AggregateError(
            failures.map((result) => result.reason),
            'Environment shutdown failed',
          );
      });
      closing = observe_shutdown(
        actual_stop,
        options,
        'Shutdown deadline expired; ownership retained: environment services',
        ['environment services'],
      );
      clearInterval(folder_timer);
      // Fence every producer now, including when setup still owns a continuation.
      for (const stop of [
        () => metrics.stop(options),
        () => updates.stop(options),
        () => move.coordinator.stop(),
      ]) {
        try {
          drains.push(
            Promise.resolve(stop()).catch((error: unknown) => {
              if (!(error instanceof ShutdownDeadlineExceeded)) throw error;
            }),
          );
        } catch (error) {
          drains.push(Promise.reject(error));
        }
      }
      return closing;
    },
    settled: () =>
      actual_stop ??
      Promise.all([
        metrics.settled(),
        updates.settled(),
        machine_updates.service.settled(),
        move.coordinator.settled(),
        starting?.catch(() => {}),
      ]).then(() => {}),
  };
}
