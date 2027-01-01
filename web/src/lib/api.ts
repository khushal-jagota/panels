import { appTooOld } from "./appTooOld";
import { serverError } from "./serverError";
import { clientFetch, type RequestTransport } from "./clientIdentity";
import { utf8ByteLength } from "./encoding";
import { mutationHeaders } from "./releaseMonitor";
import { RequestLimitError } from "./requestLimit/limit";
import { isProxyAnswer } from "./repeatedReads";

export type JsonValue =
  | null
  | boolean
  | number
  | string
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JsonObject = { [key: string]: JsonValue };

export type FetchOptions = {
  method?: string;
  cache?: RequestCache;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
  limitMs?: number;
  transport?: RequestTransport;
  /** The request goes on when its page closes. Its body can be 64 KB at most. */
  keepalive?: boolean;
  /** The outbox holds this write and sends it again. An update keeps no second copy. */
  keptInOutbox?: boolean;
  responseMetadata?: { decodedBytes?: number };
};

export class PlannerFetchError extends Error {
  code: string;
  detail?: unknown;
  status?: number;
  isPlannerError?: boolean;

  constructor(message: string, code: string, extra: Partial<PlannerFetchError> = {}) {
    super(message);
    this.name = "PlannerFetchError";
    this.code = code;
    Object.assign(this, extra);
  }
}

/** Only a 4xx answer proves that a write changed nothing. */
export function serverRefused(error: unknown): boolean {
  return error instanceof PlannerFetchError && error.status !== undefined && error.status >= 400 && error.status < 500;
}


/** No answer is not a refusal: a write that got no answer can still be saved. */
function noAnswer(method: string, code: "timeout" | "network"): PlannerFetchError {
  const words = code === "timeout" ? "The server did not answer in time." : "The server did not answer.";
  return new PlannerFetchError(
    ["GET", "HEAD", "OPTIONS"].includes(method) ? words : `${words} Check the result before another attempt.`,
    code
  );
}

/** A browser reports a lost request as a TypeError in its own words. Chrome says "network error" for an answer that stops part-way. */
export function inPlainWords(error: unknown): unknown {
  return error instanceof TypeError ? noAnswer("GET", "network") : error;
}

export async function fetchJson<T = unknown>(path: string, options: FetchOptions = {}): Promise<T> {
  let headers: Record<string, string> = { ...(options.headers || {}) };
  const method = (options.method || "GET").toUpperCase();
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    headers = await mutationHeaders(headers);
  }
  const init: RequestInit = {
    method: options.method || "GET",
    headers,
    cache: options.cache,
    signal: options.signal,
    keepalive: options.keepalive
  };
  if (options.body instanceof Blob) {
    init.body = options.body;
  } else if (options.body !== undefined && options.body !== null) {
    init.body = JSON.stringify(options.body);
    headers["Content-Type"] = "application/json";
  }

  let response: Response;
  let raw: string;
  try {
    response = await clientFetch(path, init, options.limitMs, options.transport, options.keptInOutbox);
    raw = await response.text();
  } catch (error) {
    throw noAnswer(method, error instanceof RequestLimitError ? "timeout" : "network");
  }
  if (options.responseMetadata) {
    options.responseMetadata.decodedBytes = utf8ByteLength(raw);
  }
  if (response.ok) {
    try {
      return (raw === "" ? {} : JSON.parse(raw)) as T;
    } catch {
      throw new PlannerFetchError("invalid JSON in response", "bad_json", {
        status: response.status
      });
    }
  }

  const { message, error } = serverError(raw);
  if (["GET", "HEAD"].includes(method) && message === null && !error && isProxyAnswer(response.status)) throw noAnswer(method, "network");
  if (error && "code" in error) {
    if (error.code === "desktop_update_required") appTooOld.set(true);
    throw new PlannerFetchError(message ?? "request failed", String(error.code), {
      detail: error.detail, status: response.status, isPlannerError: true
    });
  }
  throw new PlannerFetchError(message ?? `HTTP ${response.status}`, "http_error", { status: response.status });
}
