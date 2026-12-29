let offsetMs: number | null = null;
let fromHeartbeat = false;

export function noteServerTime(serverTime: number, source: "heartbeat" | "header", receivedAt = Date.now()): void {
  if (!Number.isFinite(serverTime) || (source === "header" && fromHeartbeat)) return;
  offsetMs = serverTime - receivedAt;
  fromHeartbeat = source === "heartbeat";
}

export function onDeviceClock(serverTime: number): number {
  return serverTime - (offsetMs ?? 0);
}

/** The HTTP Date header drops fractions of a second. Only apply whole seconds of that offset. */
export function serverSecondAt(deviceTime: number): number {
  const offset = offsetMs ?? 0;
  return Math.floor((deviceTime + (fromHeartbeat ? offset : Math.trunc(offset / 1000) * 1000)) / 1000);
}
