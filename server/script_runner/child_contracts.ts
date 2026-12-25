import type { ScriptFault, ScriptLimits } from './contracts.ts';

/** A fault that the script can catch. Uncaught, it is the fault of the run. */
export class ScriptFailure extends Error {
  readonly detail: ScriptFault;
  constructor(detail: ScriptFault, message: string = detail.code) {
    super(message);
    this.detail = detail;
  }
}
export interface ChildKit {
  /** Deeply frozen. */
  readonly context: unknown;
  readonly limits: ScriptLimits;
  call(operation: string, values: Record<string, unknown>): Promise<unknown>;
  freeze(value: unknown): unknown;
}
export interface ChildHelpers {
  /** The one argument of the script. */
  readonly helpers: object;
  /** True while a helper still works. A script must await each one. */
  busy?(): boolean;
  /** Adds what the helpers know to the fault of the run. */
  explain?(error: unknown, detail: ScriptFault): void;
  used?(): { request_count: number; response_bytes: number };
  /** Without this, what the script returns is not used. */
  returned?(value: unknown): unknown;
}
export type HelperFactory = (kit: ChildKit) => ChildHelpers;
