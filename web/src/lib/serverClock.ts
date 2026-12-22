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
