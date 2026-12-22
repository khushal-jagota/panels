import type { TestCompositionContext } from '../core/start.ts';
import type { MachineUpdateServiceContract } from './updates/machine/contracts.ts';
import type { EnvironmentOperations } from './runtime.ts';

export interface ExecutorUpdateBindings {
  bind_updates(service: MachineUpdateServiceContract): void;
}
export interface ProductionEnvironmentDependencies {
  readonly executor: ExecutorUpdateBindings | null;
  readonly application_root: string;
}
export type ProductionEnvironmentFactory = (
  context: TestCompositionContext,
  dependencies: ProductionEnvironmentDependencies,
) => Promise<EnvironmentOperations>;
