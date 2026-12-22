export function ensureDebug(): PlannerDebug {
  if (!window.__plannerDebug) {
    window.__plannerDebug = {
      sseOpens: 0,
      sseReconciliations: 0,
      flushes: 0
    };
  }
  return window.__plannerDebug;
}
