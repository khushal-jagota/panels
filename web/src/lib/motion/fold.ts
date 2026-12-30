import { tick } from "svelte";
import { isMoving, move } from "./engine";

type FoldOptions = {
  open: boolean;
  contentKey?: string | null;
  /** False when what is inside moves its own height: the open fold is then as tall as its content, at once. */
  follows?: boolean;
  onclosed?: () => void;
};

/**
 * Rows that arrive after the fold opened grow it from where it is, so it never stops at the
 * placeholder's height and then jumps.
 */
export function fold(node: HTMLElement, options: FoldOptions) {
  let { open, contentKey, onclosed } = options;
  const inner = () => node.firstElementChild as HTMLElement | null;
  const measure = () => {
    const box = inner();
    const height = contentKey === undefined ? box?.scrollHeight : box?.getBoundingClientRect().height;
    return { width: box?.offsetWidth ?? 0, height: height ?? 0 };
  };
  let seen: ReturnType<typeof measure> | undefined;
  if (!open) move(node, { height: 0, opacity: 0 }, "move", { from: { height: 0, opacity: 0 }, hold: true });

  let sizes: ResizeObserver | null = null;
  if (open && contentKey !== undefined) watch();
  function followContent(): void {
    const now = measure();
    const before = seen;
    seen = now;
    if (!open || !before || now.height === before.height) return;
    // A live page already moves the rows below it. A second animation here trails it.
    if (!isMoving(node) && (now.width !== before.width || node.querySelector("[data-fitting-frame]"))) return;
    move(node, { height: now.height }, "move", isMoving(node) ? {} : { from: { height: before.height } });
  }
  function watch(): void {
    const box = inner();
    if (sizes || !box || typeof ResizeObserver === "undefined") return;
    sizes = new ResizeObserver(followContent);
    sizes.observe(box);
  }
  function unwatch(): void {
    sizes?.disconnect();
    sizes = null;
  }

  return {
    async update(next: FoldOptions) {
      onclosed = next.onclosed;
      const replaced = next.contentKey !== contentKey;
      contentKey = next.contentKey;
      if (next.open === open) {
        // Measure the replacement before the next frame, ahead of ResizeObserver.
        if (open && replaced) {
          await tick();
          followContent();
        }
        return;
      }
      open = next.open;
      if (open) {
        await tick();
        if (!open) return;
        seen = measure();
        if (next.follows !== false) watch();
        move(node, { height: seen.height, opacity: 1 }, "move");
      } else {
        unwatch();
        // Approval can remove the content before this update. Keep the last visible
        // height at rest. In flight the engine already owns the height.
        const from = contentKey !== undefined && seen && !isMoving(node) ? { height: seen.height } : undefined;
        void move(node, { height: 0, opacity: 0 }, "move", { from, hold: true }).finished.then(() => { if (!open) onclosed?.(); });
      }
    },
    destroy() {
      unwatch();
    },
  };
}
