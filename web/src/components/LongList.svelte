<script lang="ts" generics="Row">
  /** A long list in its own scroll area. Every row has the same height. */
  import { onMount, tick, untrack, type Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { createLongList, holdTopRow, type RowRange } from "../lib/longList/longList";
  import LongListGap from "./LongListGap.svelte";
  type Props = Omit<HTMLAttributes<HTMLDivElement>, "onkeydown" | "onscroll"> & {
    rows: readonly Row[]; first: number; total: number; limit: number; answered: number; rowHeight: number;
    failed?: boolean; key: (row: Row) => string; row: Snippet<[Row]>;
    ask: (start: number) => void; onretry: () => void;
    /** Where the list opens, and where the person scrolled it to. */
    top?: number; onmoved?: (top: number) => void; onseen?: (seen: RowRange) => void;
  };
  let { rows, first, total, limit, answered, rowHeight, failed = false, key, row, ask, onretry, top = 0, onmoved, onseen, class: className, ...rest }: Props = $props();
  let surface: HTMLDivElement;
  let list: ReturnType<typeof createLongList> | undefined;
  let waiting = $state(false);
  let drawn = $state.raw(untrack(() => ({ rows, first, total, answered })));
  let release: (() => void) | undefined;
  const nodes = () => [...surface.querySelectorAll<HTMLElement>(":scope > .long-list-row")];

  $effect.pre(() => {
    const next = { rows, first, total, answered };
    untrack(() => {
      if (list?.leavesTheScreen({ first, count: rows.length, answered })) return;
      release ??= surface ? holdTopRow(surface, nodes) : undefined;
      drawn = next;
    });
  });
  $effect(() => {
    drawn;
    rowHeight;
    // The gaps are drawn after the rows, so the place is right only when the whole change is drawn.
    void tick().then(() => { release?.(); release = undefined; list?.look(); });
  });
  onMount(() => {
    surface.scrollTop = top;
    list = createLongList(surface, nodes, () => ({ first: drawn.first, count: drawn.rows.length, limit, total: drawn.total, rowHeight, answered: drawn.answered, ask, onseen }),
      (value) => { waiting = value; });
    list.look();
    return () => list?.destroy();
  });
  // The area takes the focus when the focused row leaves. Tab then goes on from what is on the screen.
  function tabFromHere(event: KeyboardEvent): void {
    if (event.key !== "Tab" || event.shiftKey || event.target !== surface) return;
    const top = surface.getBoundingClientRect().top;
    const link = nodes().find((node) => node.getBoundingClientRect().top >= top)?.querySelector<HTMLElement>("a, button");
    if (!link) return;
    event.preventDefault();
    link.focus();
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div {...rest} class={["long-list", className]} tabindex="-1" bind:this={surface} onkeydown={tabFromHere} onscroll={() => onmoved?.(surface.scrollTop)} data-long-list aria-busy={waiting && !failed}>
  <LongListGap rows={drawn.first} {rowHeight} failed={failed && waiting} {onretry} />
  {#each drawn.rows as item (key(item))}
    <div class="long-list-row" style:height={`${rowHeight}px`}>{@render row(item)}</div>
  {/each}
  <LongListGap rows={Math.max(0, drawn.total - drawn.first - drawn.rows.length)} {rowHeight} failed={failed && waiting} {onretry} />
</div>

<style>
  .long-list { overflow-y:auto; overflow-anchor:none; outline:none; }
  .long-list-row { box-sizing:border-box; }
</style>
