import { readable, type Readable } from "svelte/store";
import { connectionStatus, type ConnectionStatus } from "./liveSocket";
import { startedFromSaved } from "./phone/savedStart";
import { noteConnection } from "./repeatedReads";
import { errorCode } from "./ui";

export const CONNECTION_SIGN_DELAY_MS = 5_000;

export const NOT_SENT_UNREACHABLE = "Not sent: can't reach Regular Staff.";
export const NOT_DONE_UNREACHABLE = "Not done: can't reach Regular Staff.";

export type ShownConnection = "connected" | "unreachable" | "offline";

function isDown(status: ConnectionStatus): status is "unreachable" | "offline" {
  return status === "unreachable" || status === "offline";
}

// A start from the saved copy knows that the server did not answer.
let shown: ShownConnection = !startedFromSaved ? "connected" : navigator.onLine === false ? "offline" : "unreachable";
let latest: ConnectionStatus = startedFromSaved ? shown : "connecting";
let timer: ReturnType<typeof setTimeout> | undefined;
let outage = startedFromSaved ? 1 : 0;
const shownListeners = new Set<(value: ShownConnection) => void>();

function publish(next: ShownConnection): void {
  if (shown === next) return;
  if (shown === "connected") outage += 1;
  shown = next;
  for (const listener of [...shownListeners]) listener(next);
}

connectionStatus.subscribe(status => {
  noteConnection(status === "connected");
  if (status === "connecting" && startedFromSaved) return;
  const wasDown = isDown(latest);
  latest = status;
  if (!isDown(status)) {
    clearTimeout(timer);
    timer = undefined;
    publish("connected");
    return;
  }
  if (shown !== "connected") return publish(status);
  if (wasDown && timer) return;
  timer = setTimeout(() => {
    timer = undefined;
    if (isDown(latest)) publish(latest);
  }, CONNECTION_SIGN_DELAY_MS);
});

export const shownConnection: Readable<ShownConnection> = readable<ShownConnection>(shown, set => {
  set(shown);
  shownListeners.add(set);
  return () => { shownListeners.delete(set); };
});

export class RegularStaffUnreachableError extends Error {
  readonly code = "unreachable";
  readonly outage = outage;
}

export function isPastUnreachable(problem: unknown, connection: ShownConnection): boolean {
  return isRegularStaffUnreachable(problem) && (connection === "connected" || problem.outage !== outage);
}

export function reachRegularStaff(message: string): Promise<void> {
  if (!isDown(latest)) return Promise.resolve();
  if (shown !== "connected") return Promise.reject(new RegularStaffUnreachableError(message));
  return new Promise((resolve, reject) => {
    let stopStatus: () => void = () => {};
    const onShown = (value: ShownConnection) => {
      if (value === "connected") return;
      finish();
      reject(new RegularStaffUnreachableError(message));
    };
    const finish = () => { stopStatus(); shownListeners.delete(onShown); };
    shownListeners.add(onShown);
    stopStatus = connectionStatus.subscribe(status => {
      if (isDown(status)) return;
      queueMicrotask(() => { finish(); resolve(); });
    });
  });
}

const pressesGoing = new Set<string>();

export async function pressOnce(key: string, press: () => Promise<void>): Promise<boolean> {
  if (pressesGoing.has(key)) return false;
  pressesGoing.add(key);
  try { await press(); return true; } finally { pressesGoing.delete(key); }
}

export function isRegularStaffUnreachable(error: unknown): error is RegularStaffUnreachableError {
  return error instanceof RegularStaffUnreachableError;
}

export function shownReadError<T>(error: T, hasData: boolean): T | null {
  if (!error) return null;
  const code = errorCode(error);
  return hasData && (code === "network" || code === "timeout") ? null : error;
}
