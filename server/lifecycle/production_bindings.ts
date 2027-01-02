import type { ConversationCompositionContext } from '../core/start.ts';
import type {
  BackendChildFactory,
  RetainedBackendChildFactory,
} from '../conversation/backends/contracts.ts';
import type { BackendHttpRuntime } from '../conversation/snapshot/contracts.ts';
import { canonical_ticket_execution_refusal } from '../tickets/execution_admission.ts';
import { LocaleBackendChildFactory } from '../executor/routing.ts';
import {
  configure_conversation_start,
  configured_conversation_execution_refusal,
} from '../runtime/conversation_start.ts';
import {
  conversation_machine_id,
  conversation_machine_refusal,
} from '../machines/conversation_machine.ts';
import { read_machine } from '../machines/data.ts';
import { PlannerError } from '../core/contracts.ts';
import type { ReadSql } from '../core/database/contracts.ts';
import type { Ticket } from '../tickets/contracts.ts';
import type { WriteAdmission } from '../environments/write_admission.ts';
import type { StallSource } from '../stalls/contracts.ts';
import type { ProductionServerDependencies } from './production.ts';
import { BUILT_IN_DRIVERS } from '../drivers/built_in.ts';
import type { AnyAgentDriver } from '../drivers/core/driver.ts';
import {
  default_instance_configs,
  driver_registry_from_entries,
} from '../drivers/core/registry.ts';
import { KNOWN_BACKEND_INSTANCE_IDS } from '../drivers/built_in_manifests.ts';
import type { DriverRegistry, RegistryEntry } from '../drivers/core/registry.ts';
import { create_production_backend_http } from './production_http.ts';
import { applicationRootFromEnvironment } from '../core/config.ts';
import {
  create_production_environment_operations,
  release_packages,
} from '../environments/production.ts';
import { boxes_of_accounts } from '../fly/compose.ts';

export type ProductionBackendChildFactory = BackendChildFactory &
  Partial<Pick<RetainedBackendChildFactory, 'recover' | 'retained_runs'>>;
export interface ProductionBindingContext extends ConversationCompositionContext {
  readonly registry: DriverRegistry;
}
export interface ProductionBackendBindings {
  readonly drivers: readonly AnyAgentDriver[];
  readonly http: (context: ProductionBindingContext) => BackendHttpRuntime;
  readonly stall_sources: (context: ProductionBindingContext) => readonly StallSource[];
}
export interface PreparedProductionBackends {
  readonly registry: DriverRegistry;
}
export function require_backend_bindings(
  value: Partial<ProductionBackendBindings>,
): ProductionBackendBindings {
  if (!Array.isArray(value.drivers) || value.drivers.length === 0)
    throw new Error('Production backend drivers are required');
  // Every built-in backend needs a driver in production bindings, or an admitted launch has
  // nothing to run on.
  const ids = new Set<string>(default_instance_configs(value.drivers).keys());
  const missing = KNOWN_BACKEND_INSTANCE_IDS.filter((id) => !ids.has(id)).sort();
  if (missing.length)
    throw new Error(`Missing production backend factories: ${missing.join(', ')}`);
  if (typeof value.http !== 'function' || typeof value.stall_sources !== 'function')
    throw new Error('Production backend HTTP and registered stall-source bindings are required');
  return value as ProductionBackendBindings;
}
/** Work waits for a computer that is away, and for one that the home holds. */
export function start_refusals(write_admission: WriteAdmission) {
  const held = (sql: ReadSql, machine_id: string | null) =>
    write_admission.holds_computer(machine_id)
      ? new PlannerError('validation', `Waiting for ${read_machine(sql, machine_id!).name}`)
      : null;
  return {
    execution_refusal: (sql: ReadSql, ticket: Ticket) =>
      canonical_ticket_execution_refusal(sql, ticket) ?? held(sql, ticket.machine_id),
    conversation_refusal: (sql: ReadSql, id: string) =>
      conversation_machine_refusal(sql, id) ?? held(sql, conversation_machine_id(sql, id)),
  };
}
export function compose_production_backends(
  context: ConversationCompositionContext,
  prepared: PreparedProductionBackends,
  bindings: ProductionBackendBindings,
) {
  configure_conversation_start(context.database, {
    db_path: context.config.db_path,
    workspace_root: context.config.workspace_root,
    ...start_refusals(context.write_admission),
  });
  const execution_refusal = (id: string) =>
    context.database.read((sql) =>
      configured_conversation_execution_refusal(context.database, sql, id),
    );
  const executor = context.executor;
  // Every backend shares this one, because the core reads the retained runs once for each factory.
  const child_factory =
    executor == null
      ? () => {
          throw new Error('Machine execution is unavailable');
        }
      : new LocaleBackendChildFactory(context.database, executor.as_factory()).as_factory();
  const entries = prepared.registry.list().map((entry): RegistryEntry => {
    if (entry.kind !== 'live') return entry;
    return {
      ...entry,
      instance: { ...entry.instance, child_factory, supervises_local_launches: false },
    };
  });
  const registry = driver_registry_from_entries([...prepared.registry.drivers.values()], entries);
  const shared: ProductionBindingContext = { ...context, registry };
  const supplied_http = bindings.http(shared);
  const http: BackendHttpRuntime =
    context.executor == null
      ? supplied_http
      : {
          database: supplied_http.database,
          backend_snapshots: supplied_http.backend_snapshots,
          backend_state: supplied_http.backend_state,
          backend_usage: supplied_http.backend_usage,
          backend_ids: supplied_http.backend_ids,
          sign_in: (backend_key) => supplied_http.sign_in(backend_key),
          machine_catalog: (machine_id) => context.executor!.catalog_for(machine_id),
          machine_backends: (machine_id) => context.executor!.backend_controls_for(machine_id),
          drivers: supplied_http.drivers,
          driver_of: (backend_key) => supplied_http.driver_of(backend_key),
          reports_allowance_usage: (backend_key) =>
            supplied_http.reports_allowance_usage(backend_key),
          shutdown: (options) => supplied_http.shutdown?.(options) ?? Promise.resolve(),
          settled: () => supplied_http.settled(),
        };
  if (http.database !== context.database)
    throw new Error('Production backend HTTP runtime belongs to another database');
  return {
    registry,
    http,
    execution_refusal,
    stall_sources: () => [
      ...bindings.stall_sources(shared),
      ...(context.executor?.stall_sources() ?? []),
    ],
  };
}
export function prepare_machine_backends(
  drivers: readonly AnyAgentDriver[],
): PreparedProductionBackends {
  const entries: RegistryEntry[] = [...default_instance_configs(drivers)].map(
    ([instance_id, config]) => {
      const driver = drivers.find((candidate) => candidate.driver_kind === config.driver)!;
      return {
        kind: 'live',
        driver,
        instance: {
          instance_id,
          driver_kind: driver.driver_kind,
          capabilities: driver.capabilities,
          plan_selection_transition: driver.plan_selection_transition,
          child_factory: () => {
            throw new Error('The machine factory is not composed');
          },
          status: {
            version_detects_upgrade: false,
            probe: async () => {
              throw new Error('Backend status belongs to the execution machine');
            },
          },
          dispose: async () => {},
        },
      };
    },
  );
  return { registry: driver_registry_from_entries(drivers, entries) };
}
export function default_production_dependencies(): ProductionServerDependencies {
  return {
    backends: create_production_backend_bindings(),
    environments: {
      factory: create_production_environment_operations,
      dependencies: {
        application_root: applicationRootFromEnvironment(),
      },
    },
    cloud: ({ config, connections, sign_ins }) => ({
      seller: boxes_of_accounts(connections),
      sign_ins,
      machine_packages: () => release_packages(process.env, config.db_path),
    }),
  };
}

export function create_production_backend_bindings(): ProductionBackendBindings {
  return {
    drivers: BUILT_IN_DRIVERS,
    http: create_production_backend_http,
    stall_sources: () => [],
  };
}
