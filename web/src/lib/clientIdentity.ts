import { noteServerTime } from "./serverClock";
import { noteServer } from "./serverMove";
import { liveRequest } from "./liveRequests";
import { is_body_read } from '../../../server/core/http/body_reads';
import type { ClientIdentity } from '../../../server/client_versions/contracts';
import { REQUEST_LIMIT_MS } from './requestLimit/config';
import { RequestLimitError, signalWithLimit } from './requestLimit/limit';
import { get } from 'svelte/store';
import { noteUpdateRefusal, updatePause, updateRefusal, waitForUpdateWrites } from './updates/writePause';
import { isUpdateScreenReplacement, retainRefusedWrite, settleRefusedWrite } from './updates/handoff';
import { deviceRemoved, isDeviceRemoved, isRemovedHere, removedAnswer } from './deviceRemoval';

export type RequestTransport = "auto" | "http" | "upload" | "identified-send";

const DEVICE_KEY = 'panels.client-device-id';
let transientDeviceId: string | null = null;

export function randomClientId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) => value.toString(16).padStart(2, '0')).join('');
}

/** Storage can be disabled. Keep one identity for that tab when it is. */
function deviceId(): string {
  try {
    const stored = localStorage.getItem(DEVICE_KEY);
    if (stored) return stored;
    const id = transientDeviceId ??= randomClientId();
    localStorage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    return transientDeviceId ??= randomClientId();
  }
}

/** After Remove: the next identity is a new installation. */
export function forgetClientDeviceId(): void {
  transientDeviceId = randomClientId();
  try { localStorage.removeItem(DEVICE_KEY); } catch { /* storage can be disabled */ }
}

/** What the Devices list calls this browser, such as "Safari on Mac". */
export function browserName(agent: string): string {
  const browser = /Edg\//.test(agent) ? 'Edge' : /Firefox\//.test(agent) ? 'Firefox'
    : /Chrome\//.test(agent) ? 'Chrome' : /Safari\//.test(agent) ? 'Safari' : 'A browser';
  const platform = /iPhone/.test(agent) ? 'iPhone' : /iPad/.test(agent) ? 'iPad' : /Android/.test(agent) ? 'Android'
    : /Mac OS X|Macintosh/.test(agent) ? 'Mac' : /Windows/.test(agent) ? 'Windows' : /Linux/.test(agent) ? 'Linux' : null;
  return platform ? `${browser} on ${platform}` : browser;
}

/** These facts describe the loaded screens, not a later server release. */
export function browserClientIdentity(): ClientIdentity {
  const version = typeof document === 'undefined'
    ? 'development'
    : document.querySelector<HTMLMetaElement>('meta[name="panels-app-sha"]')?.content.trim() || 'development';
  const name = typeof navigator === 'undefined' ? null : browserName(navigator.userAgent);
  return { kind: 'browser', device_id: deviceId(), version, ...(name ? { name } : {}) };
}

export function clientIdentityHeaders(headers?: HeadersInit): Record<string, string> {
  const result: Record<string, string> = headers instanceof Headers
    ? Object.fromEntries(headers.entries())
    : Array.isArray(headers) ? Object.fromEntries(headers) : { ...headers };
  for (const name of Object.keys(result)) if (name.toLowerCase() === 'x-panels-client') delete result[name];
  result['X-Panels-Client'] = JSON.stringify(browserClientIdentity());
  return result;
}

/** Fetch cannot report when the upload ends. Keep the final timer through the entire answer. */
function uploadJson(path: string, init: RequestInit, limit: number, local: boolean): Promise<Response> {
  return new Promise((resolve, reject) => {
    const { signal, body } = init;
    signal?.throwIfAborted();
    if (typeof body !== "string") throw new TypeError("Expected a JSON upload.");
    const request = new XMLHttpRequest();
    request.open(init.method ?? "POST", path);
    const headers = local ? clientIdentityHeaders(init.headers) : init.headers;
    new Headers(headers).forEach((value, name) => request.setRequestHeader(name, value));
    let timer: ReturnType<typeof setTimeout>;
    const abort = () => { reject(signal?.reason); request.abort(); };
    const restart = () => {
      clearTimeout(timer);
      timer = setTimeout(() => { reject(new RequestLimitError()); request.abort(); }, limit);
    };
    request.upload.onprogress = restart;
    request.upload.onload = restart;
    request.onload = () => {
      const headers = new Headers();
      for (const line of request.getAllResponseHeaders().split("\r\n")) {
        const colon = line.indexOf(":");
        if (colon > 0) headers.append(line.slice(0, colon), line.slice(colon + 1));
      }
      const date = headers.get("date");
      if (local && date) noteServerTime(Date.parse(date), "header");
      resolve(new Response(request.responseText || null, { status: request.status, headers }));
    };
    request.onerror = () => reject(new TypeError("Upload failed."));
    request.onloadend = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    request.send(body);
    signal?.addEventListener("abort", abort, { once: true });
    restart();
  });
}

/**
 * Explicit Panels fetch boundary. External file links receive no device identity.
 *
 * Every request has a time limit. A request that names no limit gets the ordinary one.
 * At the limit the request ends with a `RequestLimitError`.
 */
export async function clientFetch(input: string, init: RequestInit = {}, limitMs = REQUEST_LIMIT_MS, transport: RequestTransport = "auto", keptInOutbox = false): Promise<Response> {
  const relative = /^\/(api|files)(\/|$)/.test(input);
  const sameServer = typeof location !== 'undefined' && (() => {
    try {
      const url = new URL(input, location.href);
      return url.origin === location.origin && /^\/(api|files)(\/|$)/.test(url.pathname);
    } catch { return false; }
  })();
  const local = relative || sameServer;
  const response = withUpdateWritePause(input, init, () => {
    if (transport === "upload") return uploadJson(input, init, limitMs, local);
    const signal = signalWithLimit(limitMs, init.signal);
    const http = () => fetch(input, {
      ...init, signal,
      ...(local ? { headers: clientIdentityHeaders(init.headers) } : {})
    }).then(response => {
      const date = local ? response.headers?.get("date") : null;
      if (date) noteServerTime(Date.parse(date), "header");
      return response;
    });
    if (transport === "http") return http();
    return liveRequest(input, init, signal, transport === "identified-send" ? http : undefined) ?? http();
  }, keptInOutbox);
  if (!local) return response;
  return response.then(async (answer) => {
    noteServer(answer);
    if (await isDeviceRemoved(answer)) deviceRemoved();
    return answer;
  });
}

/** A sign-out, a sign-in start or the code pasted for one. Each belongs to the open sheet only: sent
 *  later, it would sign a machine out or in with nobody there. A cancel names its session and can wait. */
export function isSignInWrite(method: string, path: string): boolean {
  return method !== "GET" && /^\/api\/(conversation\/backends\/[^/]+|github)\/sign-in(\/[^/]+\/return-url)?$/.test(path.split("?")[0]);
}

/** Fetch and progress uploads share one admission boundary. */
export async function withUpdateWritePause(input: string, init: RequestInit, dispatch: () => Promise<Response>, keptInOutbox = false): Promise<Response> {
  const method = (init.method ?? "GET").toUpperCase();
  let path = input;
  let local = /^\/(api|files)(\/|$)/.test(input);
  if (!local && typeof location !== "undefined") {
    try {
      const url = new URL(input, location.href);
      path = url.pathname;
      local = url.origin === location.origin && /^\/(api|files)(\/|$)/.test(path);
    } catch { /* External requests do not wait on Panels admission. */ }
  }
  // After this browser erased itself, nothing more reaches the home, uploads included.
  if (local && isRemovedHere()) return removedAnswer();
  const updateWrite = local && !["GET", "HEAD", "OPTIONS"].includes(method)
    && !is_body_read(method, path.split("?")[0])
    && !path.startsWith("/api/updates") && !path.startsWith("/api/executor/");
  // A destructive confirmation belongs to this interaction only. Never hold
  // a Ticket deletion for later or replay it after an update refusal.
  const ticketDelete = updateWrite && method === "DELETE" && /^\/api\/tickets\/[^/?]+$/.test(path.split("?")[0]);
  const signInWrite = updateWrite && isSignInWrite(method, path);
  const refuseSignIn = () => Response.json({ error: {
    code: "update_in_progress", message: "Wait for the update to finish, then try again."
  } }, { status: 503 });
  // A credential write waits in memory only. Its secret never goes to storage, also across a restart.
  // The outbox keeps its own writes and sends them again, so a copy here would be a second sender.
  // A voice recording waits in memory too. `voiceNotes` keeps it, and words sent for later would reach no draft.
  const keepable = !keptInOutbox && !path.startsWith("/api/credentials/") && path !== "/api/conversation/voice-transcriptions";
  let retained: string | null = null;
  try {
    for (;;) {
      if (updateWrite && (get(updatePause).blocked || isUpdateScreenReplacement())) {
        if (ticketDelete) return Response.json({ error: {
          code: "update_in_progress", message: "Wait for the update to finish before you delete a Worker."
        } }, { status: 503 });
        if (signInWrite) return refuseSignIn();
        if (keepable) retained ??= await retainRefusedWrite(input, init);
        await waitForUpdateWrites(init.signal);
      }
      // Remove before dispatch: a network failure after this point has an uncertain outcome.
      if (retained !== null) { await settleRefusedWrite(retained); retained = null; }
      const response = await dispatch();
      const refusal = updateWrite ? await updateRefusal(response) : null;
      if (refusal === null) return response;
      noteUpdateRefusal(refusal);
      if (ticketDelete) return response;
      if (signInWrite) return refuseSignIn();
      if (keepable) retained = await retainRefusedWrite(input, init);
      await waitForUpdateWrites(init.signal);
    }
  } catch (error) {
    if (retained !== null && !isUpdateScreenReplacement()) await settleRefusedWrite(retained);
    throw error;
  }
}
