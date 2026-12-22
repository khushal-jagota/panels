export interface ChangePings {
  drained(): void;
  busy(): boolean;
  stop(): void;
}

export function coalesced_change_pings(
  signal: { subscribe(callback: () => void): () => void },
  deliver: () => boolean,
): ChangePings {
  let changed = false;
  let owing = false;
  let stopped = false;
  let scheduled: NodeJS.Immediate | undefined;
  const flush = (): void => {
    scheduled = undefined;
    if (!owing && !stopped) {
      changed = false;
      owing = !deliver();
    }
  };
  const unsubscribe = signal.subscribe(() => {
    changed = true;
    if (!scheduled && !owing) scheduled = setImmediate(flush);
  });
  return {
    drained() {
      owing = false;
      if (changed && !stopped) flush();
    },
    busy: () => changed || owing,
    stop() {
      stopped = true;
      if (scheduled) clearImmediate(scheduled);
      unsubscribe();
    },
  };
}
