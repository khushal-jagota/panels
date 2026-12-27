import type { DriverManifest } from '../../drivers/core/manifest.ts';
import type { OwnedChildProcesses, OwnedOneShotChildren } from '../../lifecycle/contracts.ts';

export type AgentDriverManifest = Pick<DriverManifest, 'executable' | 'home'>;
export interface ProgramHost {
  /** One private folder for each agent is in it. No backup and no move of the home takes it. */
  readonly folder: string;
  readonly environment: Readonly<Record<string, string | undefined>>;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
}
