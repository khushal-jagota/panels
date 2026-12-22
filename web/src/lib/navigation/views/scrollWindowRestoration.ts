/** Each paged rail list owns its page intent. */
export interface ScrollWindowRestoration {
  surface: HTMLElement;
  /** Check the rendered page and retire an intent whose anchor disappeared. */
  eligible(): boolean;
  restore(): void;
  /** Capture movement before layout changes, then suspend until synchronization. */
  captureBeforePublication?(): void;
  /** A scripted scroll must not look like user travel to another window. */
  synchronize(): void;
  dispose(): void;
}

export interface ScrollWindowCoordinator {
  register(entry: ScrollWindowRestoration): () => void;
  captureBeforePublication(): void;
  /** Temporarily exclude native layout anchoring while explicit intents own this surface. */
  holdNativeAnchoring(surface: HTMLElement): () => void;
  /** Restore each list whose page has arrived. */
  flush(): void;
  dispose(): void;
}

/** This phase runs after row publication and before the rail's final measurement. */
export function createScrollWindowCoordinator(): ScrollWindowCoordinator {
  const entries = new Set<ScrollWindowRestoration>();
  let disposed = false;
  const anchoring = new Map<HTMLElement, {holders:number; value:string; priority:string}>();
  function restoreAnchoring(surface:HTMLElement, held:{value:string;priority:string}) {
    if (held.value) surface.style.setProperty("overflow-anchor", held.value, held.priority);
    else surface.style.removeProperty("overflow-anchor");
  }
  return {
    register(entry) {
      if (!disposed) entries.add(entry);
      return () => entries.delete(entry);
    },
    captureBeforePublication() {
      if (!disposed) for (const entry of entries) entry.captureBeforePublication?.();
    },
    holdNativeAnchoring(surface) {
      if (disposed) return () => {};
      let held = anchoring.get(surface);
      if (!held) {
        held = {holders:0, value:surface.style.getPropertyValue("overflow-anchor"),
          priority:surface.style.getPropertyPriority("overflow-anchor")};
        anchoring.set(surface, held);
        surface.style.setProperty("overflow-anchor", "none");
      }
      held.holders++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--held.holders === 0 && anchoring.get(surface) === held) {
          restoreAnchoring(surface, held);
          anchoring.delete(surface);
        }
      };
    },
    flush() {
      if (disposed) return;
      for (const entry of entries) if (entry.eligible()) entry.restore();
      // Publication itself can clamp any registered surface, even one that restores nothing.
      for (const entry of entries) entry.synchronize();
    },
    dispose() {
      disposed = true;
      for (const entry of entries) entry.dispose();
      entries.clear();
      for (const [surface, held] of anchoring) restoreAnchoring(surface, held);
      anchoring.clear();
    }
  };
}
