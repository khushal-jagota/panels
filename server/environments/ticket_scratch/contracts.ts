import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';

export interface ScratchLayout {
  readonly repository: string;
  readonly folders: readonly string[];
}
export interface ScratchPassOptions {
  signal?: AbortSignal;
  admit_path?: (path: string) => string;
  /** The checkout belongs to an agent that asks first. A call that does not know it leaves it out. */
  checkout_asks_first?: boolean;
  git_execution?: {
    readonly children: OwnedOneShotChildren;
    readonly environment: Readonly<NodeJS.ProcessEnv>;
    /** Settings that reach Git although its other `GIT_` names are left out. */
    readonly git_environment?: () => Readonly<Record<string, string>>;
  };
}
export interface GitResult {
  returncode: number;
  stdout: string;
  stderr: string;
}
