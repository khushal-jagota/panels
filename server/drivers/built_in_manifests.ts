import { BUILT_IN_DRIVERS } from './built_in.ts';
import type { AnyAgentDriver } from './core/driver.ts';
import { default_instance_id_for_driver } from './core/identity.ts';
import type { BackendInstanceId } from './core/identity.ts';

export type BuiltInDriverFacts = Pick<
  AnyAgentDriver,
  | 'driver_kind'
  | 'manifest'
  | 'client'
  | 'cloud_start'
  | 'readable_tool_call_detail'
  | 'recorded_subagent_launches'
>;
export const BUILT_IN_MANIFESTS: readonly BuiltInDriverFacts[] = BUILT_IN_DRIVERS;
export const KNOWN_BACKEND_INSTANCE_IDS: readonly BackendInstanceId[] = BUILT_IN_MANIFESTS.map(
  (driver) => default_instance_id_for_driver(driver.driver_kind),
);
export function built_in_driver_of(id: string): BuiltInDriverFacts | undefined {
  return BUILT_IN_MANIFESTS.find(
    (driver) => default_instance_id_for_driver(driver.driver_kind) === id,
  );
}
