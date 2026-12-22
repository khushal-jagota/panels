import { clientFetch, type RequestTransport } from "./clientIdentity";
import { mutationHeaders } from "./releaseMonitor";
import { RequestLimitError } from "./requestLimit/limit";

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

function makePlannerError(envelope: JsonObject, status: number): PlannerFetchError {
  return new PlannerFetchError(String(envelope.message || "request failed"), String(envelope.code), {
    detail: envelope.detail,
    status,
    isPlannerError: true
  });
}

/** No answer is not a refusal: a write that got no answer can still be saved. */
function noAnswer(method: string): PlannerFetchError {
  return new PlannerFetchError(
    ["GET", "HEAD", "OPTIONS"].includes(method)
      ? "The server did not answer in time."
      : "The server did not answer in time. Check the result before another attempt.",
    "timeout"
  );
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
  if (options.body !== undefined && options.body !== null) {
    init.body = JSON.stringify(options.body);
    headers["Content-Type"] = "application/json";
  }

  let response: Response;
  let raw: string;
  try {
    response = await clientFetch(path, init, options.limitMs, options.transport, options.keptInOutbox);
    raw = await response.text();
  } catch (error) {
    if (error instanceof RequestLimitError) throw noAnswer(method);
    throw new PlannerFetchError("network error", "network");
  }
  if (options.responseMetadata) {
    options.responseMetadata.decodedBytes = new TextEncoder().encode(raw).byteLength;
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

  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (
    parsed &&
    typeof parsed === "object" &&
    "error" in parsed &&
    parsed.error &&
    typeof parsed.error === "object" &&
    "code" in parsed.error
  ) {
    throw makePlannerError(parsed.error as JsonObject, response.status);
  }
  const detail = parsed && typeof parsed === "object" && "detail" in parsed ? parsed.detail : undefined;
  throw new PlannerFetchError(
    typeof detail === "string" && detail !== "" ? detail : `HTTP ${response.status}`,
    "http_error",
    { status: response.status }
  );
}

export async function fetchText(path: string): Promise<string> {
  const response = await clientFetch(path);
  if (!response.ok) {
    throw new PlannerFetchError(`HTTP ${response.status}`, "http_error", {
      status: response.status
    });
  }
  return response.text();
}
