import type { BackendSnapshot } from "../../src/lib/conversation/wire";

export function readiness(state = "unknown", reason: string | null = null): BackendSnapshot["readiness"] {
  const read = { last_good_at: null, stale: false, reason: null };
  return { selectable: reason === null, reason, login: { ...read, state }, models: read };
}
