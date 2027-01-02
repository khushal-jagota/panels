<script lang="ts">
  import type { Snippet } from "svelte";
  import { onMount } from "svelte";
  import { registerEscapeCloser } from "../../../lib/keyboard/layer.svelte";
  import { openPopover, popoverOut } from "../../../lib/motion/popover";

  let { from, edge = () => 0, side = "below", width, label, at = null, close, children }: {
    /** What it belongs to. A press there does not close it. */
    from: () => DOMRect | null | undefined; /** The card beside an event does not stand left of it. */
    edge?: () => number; side?: "below" | "beside"; width: number; label: string;
    /** A place that the person chose by hand. */
    at?: { x: number; y: number } | null; close: () => void; children: Snippet;
  } = $props();
  const GAP = 6, MARGIN = 8, HEADER = 60;
  let node: HTMLElement;

  function place(): void {
    const w = node.offsetWidth, h = node.offsetHeight, W = innerWidth, H = innerHeight;
    let x: number, y: number;
    if (at) ({ x, y } = at);
    else {
      const box = from();
      // The event is away from the screen, so the card stays where it is.
      if (!box) { if (!node.style.left) { node.style.left = `${W - w - MARGIN}px`; node.style.top = `${HEADER}px`; } return; }
      if (side === "beside") {
        const after = box.right + GAP + 2, before = box.left - GAP - 2 - w;
        x = after + w <= W - MARGIN ? after : before >= Math.max(MARGIN, edge()) ? before : W - w - MARGIN;
        y = Math.max(box.top, HEADER) - 4;
      } else {
        x = box.left;
        y = box.bottom + GAP + h <= H - MARGIN || box.top - GAP - h < MARGIN ? box.bottom + GAP : box.top - GAP - h;
      }
    }
    node.style.left = `${Math.max(MARGIN, Math.min(x, W - w - MARGIN))}px`;
    node.style.top = `${Math.max(MARGIN, Math.min(y, H - h - MARGIN))}px`;
    node.style.maxHeight = `${H - 2 * MARGIN}px`;
  }
  function outside(event: PointerEvent): void {
    if (event.composedPath().includes(node)) return;
    const box = from();
    if (box && event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom) return;
    close();
  }
  onMount(() => {
    node.showPopover();
    place();
    openPopover(node, side === "beside" ? "right" : "bottom");
    const sizes = new ResizeObserver(place);
    sizes.observe(node);
    addEventListener("resize", place);
    addEventListener("pointerdown", outside, true);
    const stop = registerEscapeCloser(() => { close(); return true; });
    return () => { stop(); sizes.disconnect(); removeEventListener("resize", place); removeEventListener("pointerdown", outside, true); };
  });
  $effect(() => { void at?.x; void at?.y; place(); });
</script>

<div bind:this={node} class="float popover-panel" popover="manual" role="dialog" aria-label={label} tabindex="-1" style:width={`${width}px`} out:popoverOut>{@render children()}</div>

<style>
  .float { position:fixed; inset:auto; margin:0; padding:0; box-sizing:border-box; overflow:auto; scrollbar-width:none; color:var(--tone-primary); outline:0; border:0; border-radius:var(--popover-radius); background:var(--popover-fill); box-shadow:var(--popover-shadow); }
</style>
