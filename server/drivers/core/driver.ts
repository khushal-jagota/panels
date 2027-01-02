import type { BackendChildFactory } from '../../conversation/backends/contracts.ts';
import type { BackendUsageAdapter } from '../../conversation/backend_usage/contracts.ts';
import type { OwnedOneShotChildren, StopOptions } from '../../lifecycle/contracts.ts';
import type { SmallAgentCall } from '../../small_agent/contracts.ts';
import type { BackendCapabilities } from './capabilities.ts';
import type { DriverClientDefinition } from './client.ts';
import type { ExecutorDriver } from './executor.ts';
import type { DriverHost } from './host.ts';
import type { BackendInstanceId, DriverKind } from './identity.ts';
import type { DriverManifest } from './manifest.ts';
import type { DriverSavedPaths } from './saved_paths.ts';
import type { SelectionTransitionInput, SelectionTransitionPlan } from './selection.ts';
import type { DriverSignInController } from './sign_in.ts';
import type { DriverStatus } from './status.ts';
import type { TranscriptUsageSource } from './usage.ts';

export interface DriverCreateInput<Config> {
  readonly instance_id: BackendInstanceId;
  readonly config: Config;
}
export interface AgentDriver<Config> {
  readonly driver_kind: DriverKind;
  readonly has_default_instance?: boolean;
  readonly client: DriverClientDefinition;
  readonly manifest: DriverManifest;
  readonly capabilities: BackendCapabilities;
  plan_selection_transition(input: SelectionTransitionInput): SelectionTransitionPlan;
  readonly home_instructions_file: string;
  /** Only for a program that finds something by the path of a folder where an agent works. */
  saved_paths?(): Promise<DriverSavedPaths>;
  readonly config: { parse(raw: unknown): Config; defaults(host: DriverHost): Config };
  create(
    input: DriverCreateInput<Config>,
    host: DriverHost,
    signal: AbortSignal,
  ): Promise<DriverInstance>;
  executor(machine_id?: string): Promise<ExecutorDriver | null>;
  readable_tool_call_detail?(detail: string): string | null;
  readonly recorded_subagent_launches?:
    | { readonly kind: 'completed_tool'; readonly titles: readonly string[] }
    | { readonly kind: 'background_start'; readonly id_prefix: string };
  transcript_usage?(environment: DriverHost['environment']): Promise<TranscriptUsageSource>;
  /** Only for a program that can run one question with no tools, no settings and no saved chat. */
  answer_question?(
    call: SmallAgentCall,
    host: {
      readonly children: OwnedOneShotChildren;
      readonly environment: DriverHost['environment'];
      readonly signal: AbortSignal;
      readonly report_cost?: (cost_usd: number) => void;
    },
  ): Promise<string>;
}
export type AnyAgentDriver = AgentDriver<any>;

export interface DriverInstance {
  readonly instance_id: BackendInstanceId;
  readonly driver_kind: DriverKind;
  readonly capabilities: BackendCapabilities;
  readonly child_factory: BackendChildFactory;
  readonly status: DriverStatus;
  readonly allowance_usage?: BackendUsageAdapter;
  readonly sign_in?: DriverSignInController;
  /** Every local child reports a supervision record before `start()` resolves. */
  readonly supervises_local_launches?: boolean;
  /** Must not use `this`: callers spread instances. */
  plan_selection_transition(input: SelectionTransitionInput): SelectionTransitionPlan;
  /** Must not rely on `this`: callers may spread an instance. May be called again. */
  dispose(options?: StopOptions): Promise<void>;
}
export const NO_DRIVER_CONFIG: AgentDriver<null>['config'] = {
  parse: () => null,
  defaults: () => null,
};
