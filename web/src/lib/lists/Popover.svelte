<script lang="ts">
  import type { Placement, VirtualElement } from "@floating-ui/dom";
  import type { Snippet } from "svelte";
  import { floatingPanel } from "../floatingPanel";
  import { popoverIn, popoverOut } from "../motion/popover";

  let { at, placement = "bottom-start", role, label, width, onclose, onopen, onkey, children }: {
    at: Element | VirtualElement;
    placement?: Placement;
    role: "menu" | "dialog";
    label: string;
    width: number;
    /** `back` says that the focus goes back to where it was, and not to what the person pressed. */
    onclose: (back: boolean) => void;
    onopen?: (panel: HTMLElement) => void;
    onkey?: (event: KeyboardEvent, panel: HTMLElement) => void;
    children: Snippet;
  } = $props();

  let panel = $state<HTMLElement>();

  function key(event: KeyboardEvent): void {
    // The page around it has keys of its own.
    event.stopPropagation();
    if (event.key === "Escape") { event.preventDefault(); onclose(true); }
    else if (panel) onkey?.(event, panel);
  }
  function outside({ target }: PointerEvent): void {
    if (!panel?.contains(target as Node) && !(at instanceof Element && at.contains(target as Node))) onclose(false);
  }
</script>

<svelte:window onpointerdowncapture={outside} />

<div class="popover-panel" {role} aria-label={label} tabindex="-1" popover="manual" in:popoverIn out:popoverOut bind:this={panel} onkeydown={key} style:width={`${width}px`}
  {@attach floatingPanel(at, placement, () => { if (panel) onopen?.(panel); })}>
  {@render children()}
</div>

<style>
  div { box-sizing:border-box; max-width:calc(100vw - 2 * var(--space-2)); padding:var(--space-1); overflow:auto; border:0; border-radius:var(--radius-lg); background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); scrollbar-width:none; }
  div:focus-visible { outline:0; }
</style>
