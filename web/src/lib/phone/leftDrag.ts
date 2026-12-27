import type { Moved } from "./drag";

/** What a drag to the left moves on the page that is open. Only Review has something. */
let offered: (() => Moved | null) | null = null;

export function offerLeftDrag(moved: () => Moved | null): () => void {
  offered = moved;
  return () => { if (offered === moved) offered = null; };
}

export const leftDrag = (): Moved | null => offered?.() ?? null;
