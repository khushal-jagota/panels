import type { ScriptAgent } from '../agent_identity/scripts.ts';
export interface ScriptLimits {
  wall_seconds: number;
  output_bytes: number;
  response_bytes: number;
  heap_megabytes: number;
}
export type ScriptBudget = 'wall_seconds' | 'output_bytes' | 'response_bytes' | 'heap_bytes';
export type RunnerFaultCode =
  'runtime_failure' | 'malformed_protocol' | 'budget_exhausted' | 'interrupted';
/** Only named facts leave the child, never the message of an exception. */
export interface ScriptFault<Code extends string = string> {
  code: Code;
  budget: ScriptBudget | null;
  http_status: number | null;
  exception_type: string | null;
  source_line: number | null;
  response_body: string | null;
}
export interface ScriptAnswer {
  value?: unknown;
  fault?: ScriptFault | null;
  /** This answer brings outside data, so it uses the response budget. */
  counted?: boolean;
}
/** A throw ends the run as a broken protocol. A refusal goes back to the script as a fault. */
export type ScriptOperation = (
  values: Record<string, unknown>,
) => ScriptAnswer | Promise<ScriptAnswer>;
export interface ScriptJob {
  agent?: ScriptAgent;
  id: string;
  text: string;
  context: unknown;
  limits: ScriptLimits;
  /** On the clock of `performance.now()`, in seconds. */
  deadline_monotonic: number;
  /** A module of ours that the child loads. Its default export is a `HelperFactory`. */
  helpers: URL;
  /** What the home does when a helper calls it. */
  operations: Readonly<Record<string, ScriptOperation>>;
  /** The faults that the helpers can name, beside those of the runner. */
  fault_codes: readonly string[];
  /** The most characters of a refused answer that a fault keeps. */
  excerpt_characters: number;
}
export interface ScriptMetrics {
  request_count: number;
  response_bytes: number;
  child_output_bytes: number;
  elapsed_milliseconds: number;
  script_cpu_milliseconds: number;
}
export interface ScriptOutcome {
  fault: ScriptFault | null;
  /** What `returned` of the helpers gave. Null when the run failed. */
  value: unknown;
  metrics: ScriptMetrics;
}
export function script_fault<Code extends string>(
  code: Code,
  extra: Partial<Omit<ScriptFault, 'code'>> = {},
): ScriptFault<Code> {
  return {
    code,
    budget: null,
    http_status: null,
    exception_type: null,
    source_line: null,
    response_body: null,
    ...extra,
  };
}
/** A script gets this in place of an address, so its command never takes the standard one. */
export const UNKNOWN_HOME_ADDRESS = 'unknown-home-of-this-script';
