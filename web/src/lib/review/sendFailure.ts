import { PlannerFetchError } from "../api";

/** What to do with saved work after a send that failed. */
export type AfterFailure =
  /** Keep it and send it again after a wait. */
  | { do: "wait"; serverErrors: number }
  /** Keep it until the app is updated or signed in. No timer runs. */
  | { do: "hold" }
  | { do: "give_back" };

/** A decision comes back to the owner after this many. */
const SERVER_ERROR_LIMIT = 5;
const RETRY_MS = [5_000, 10_000, 20_000, 30_000];

/** The wait before the next send, after this many answers that were errors. */
export function retryDelay(serverErrors: number): number {
  return RETRY_MS[Math.min(Math.max(serverErrors, 1), RETRY_MS.length) - 1];
}

/**
 * A lost network has no limit, because nothing was answered. Only our own server can refuse: a
 * proxy, a sign-in page or another program can also answer 403 or 404, and that says nothing
 * about the work. Every other answer counts as a server error. Work that has no place to come back
 * to sets no limit for those.
 */
export function afterFailure(error: unknown, serverErrors: number, serverErrorLimit = SERVER_ERROR_LIMIT): AfterFailure {
  const answer = error instanceof PlannerFetchError ? error : null;
  if (answer && answer.status === undefined) return { do: "wait", serverErrors };
  const status = answer?.status ?? 0;
  if (status === 401 || status === 426) return { do: "hold" };
  if (answer?.isPlannerError && status >= 400 && status < 500 && status !== 408 && status !== 429) return { do: "give_back" };
  return serverErrors + 1 < serverErrorLimit ? { do: "wait", serverErrors: serverErrors + 1 } : { do: "give_back" };
}
