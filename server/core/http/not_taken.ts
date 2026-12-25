import { PlannerError } from '../contracts.ts';

/**
 * The server refused this request before it did anything, so the caller can do it again or
 * elsewhere. A status alone never says that, because a proxy can answer 502 for work that ran.
 */
export const NOT_TAKEN_HEADER = 'x-panels-write-admitted';
export const NOT_TAKEN = { [NOT_TAKEN_HEADER]: 'false' } as const;
export const says_not_taken = (headers: Readonly<Record<string, unknown>>): boolean =>
  headers[NOT_TAKEN_HEADER] === 'false';

/** Thrown only before any effect. */
export class NotTaken extends PlannerError {
  constructor(message: string, code = 'retry_later') {
    super(code, message);
  }
}
