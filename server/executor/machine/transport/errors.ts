import { MACHINE_REMOVED_CODE } from '../../../machines/contracts.ts';
import { ExecutorValidationError } from '../../protocol.ts';
/** Transport diagnostics must never include provider or request payloads. */
export class ExecutorHttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  constructor(status: number, code: string, message = '') {
    super(`executor route answered ${status} ${code}`);
    this.name = 'ExecutorHttpError';
    this.status = status;
    this.code = code;
    this.message = message;
  }
  toString(): string {
    return `ExecutorHttpError: executor route answered ${this.status} ${this.code}`;
  }
}
export class HttpTimeout extends Error {
  constructor() {
    super('executor request timed out');
    this.name = 'TimeoutError';
  }
}
export function failure_name(error: unknown): string {
  if (!(error instanceof Error)) return 'Error';
  const name =
    error instanceof ExecutorHttpError ? `HTTP ${error.status} ${error.code}` : error.name;
  return name + (error.cause instanceof Error ? ` from ${error.cause.name}` : '');
}
export function http_error(status: number, body: Uint8Array): ExecutorHttpError {
  let code = 'unknown',
    message = '';
  try {
    const payload: unknown = JSON.parse(Buffer.from(body).toString('utf8'));
    if (payload && typeof payload === 'object' && 'error' in payload) {
      const error = payload.error;
      if (error && typeof error === 'object') {
        if (
          'code' in error &&
          typeof error.code === 'string' &&
          /^[a-z0-9_.-]{1,64}$/.test(error.code)
        )
          code = error.code;
        if ('message' in error && typeof error.message === 'string')
          message = [...error.message].slice(0, 500).join('');
      }
    }
  } catch {}
  return new ExecutorHttpError(status, code, message);
}

/**
 * Failures of requests that had no effect: they did not reach the home, or the home said so with
 * its mark. Nothing else about an error proves that.
 */
const not_taken = new WeakSet<object>();
export function mark_not_taken<T>(error: T): T {
  if (error instanceof Error) not_taken.add(error);
  return error;
}
export const was_not_taken = (error: unknown): boolean =>
  error instanceof Error && not_taken.has(error);

export function home_fault(error: unknown): 'not_taken' | 'refused' | 'no_answer' {
  if (was_not_taken(error)) return 'not_taken';
  return error instanceof ExecutorValidationError ||
    (error instanceof ExecutorHttpError && error.status < 500)
    ? 'refused'
    : 'no_answer';
}

/** The client accepts an answer only from the saved server, so this one is the server's own. */
export function says_removed(error: unknown): boolean {
  return (
    error instanceof ExecutorHttpError &&
    error.status === 410 &&
    error.code === MACHINE_REMOVED_CODE
  );
}
