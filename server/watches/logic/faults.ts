import type { ScriptFault } from '../../script_runner/index.ts';
import { LOOK_LIMITS, LOOKS_BEFORE_NOTICE } from '../configuration.ts';
import type { WatchFault, WatchFaultCode } from '../contracts.ts';

/** The faults that a helper names, with a sentence of its own. */
export const HELPER_FAULTS: readonly WatchFaultCode[] = [
  'signed_out',
  'slow_down',
  'service_failed',
  'not_allowed',
  'needs_answer',
  'no_answer',
  'small_agent_failed',
  'invalid_use',
  'interrupted',
];
/** An error of ours must not read as a mistake of the script. */
export const OUR_FAULT = 'Regular Staff itself failed here. The log of the server has the error.';
export function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?…]$/.test(trimmed) ? trimmed : trimmed + '.';
}
const LIMITS = {
  wall_seconds: `The look took longer than ${LOOK_LIMITS.wall_seconds} seconds.`,
  output_bytes: 'The script wrote too much output.',
  response_bytes: 'The answers of the services were too large for one look.',
  heap_bytes: 'The script used too much memory of the computer.',
} as const;

export function look_fault(fault: ScriptFault): WatchFault {
  const said = fault.response_body?.trim();
  if ((HELPER_FAULTS as readonly string[]).includes(fault.code))
    return {
      code: fault.code as WatchFaultCode,
      message: sentence(said || 'A helper of the script failed'),
    };
  if (fault.code === 'budget_exhausted')
    return { code: 'limit', message: LIMITS[fault.budget ?? 'wall_seconds'] };
  if (fault.code === 'malformed_protocol')
    return {
      code: 'script_failed',
      message: 'The script ended while a helper still worked. Use await with each helper.',
    };
  const place = fault.source_line === null ? '' : ` in line ${fault.source_line}`;
  return {
    code: 'script_failed',
    message: sentence(
      `The script stopped${place}` +
        (said || fault.exception_type
          ? `: ${[fault.exception_type, said].filter(Boolean).join(', ')}`
          : ''),
    ),
  };
}
export function fault_for_agent({ message, next_step }: WatchFault): string {
  return [sentence(message), next_step].filter(Boolean).join(' ');
}
/** The agent hears one time that its script is broken, until the script works again. */
export function tells_agent(
  fault: WatchFault,
  failures: number,
  already_told: boolean,
  delayed: boolean,
): boolean {
  return (
    !already_told && (delayed || fault.code === 'signed_out' || failures >= LOOKS_BEFORE_NOTICE)
  );
}
