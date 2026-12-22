<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import { move, type MotionValues } from "../../../lib/motion/engine";
  import { arrive, leave } from "../../../lib/motion/presence";

  /* The path of the stages beside the open stage. At phone width the path stands above it.
     When another stage opens, it takes the place of the old one. */
  let { selected, indexOf, sideways, rail, stage, below, onLeft, onMoved, element = $bindable(), ...rest }: {
    selected: string;
    indexOf: (id: string) => number;
    sideways: boolean;
    rail: Snippet;
    stage: Snippet<[string]>;
    /** Stands under the open stage and stays when another one opens. */
    below?: Snippet;
    /** Gets the end of the move that a new stage starts. */
    onMoved?: (end: Promise<void>) => void;
    /** Another stage took the place of this one. */
    onLeft?: (id: string) => void;
    element?: HTMLElement;
    [attribute: `data-${string}`]: unknown;
  } = $props();

  let box: HTMLElement;
  /** 1 when the new stage comes after the old one. */
  let direction = $state(1);
  const beside = (distance: number): MotionValues => ({ opacity: 0, [sideways ? "x" : "y"]: distance * direction });

  let drawn = untrack(() => selected);
  let drawnAt = untrack(() => indexOf(selected));
  let tall = 0;
  $effect.pre(() => {
    if (selected === drawn) return;
    untrack(() => {
      direction = indexOf(selected) >= drawnAt ? 1 : -1;
      tall = box.getBoundingClientRect().height;
    });
  });
  $effect(() => {
    if (selected === drawn) { drawnAt = indexOf(selected); return; }
    onLeft?.(drawn);
    drawn = selected;
    drawnAt = untrack(() => indexOf(selected));
    const next = box.querySelector<HTMLElement>(`[data-stage-panel="${CSS.escape(selected)}"]`);
    if (!next) return;
    // The stage that leaves takes no room.
    for (const panel of box.children) panel.classList.toggle("stage-leaves", panel !== next);
    onMoved?.(move(box, { height: next.offsetHeight }, "move", { from: { height: tall } }).finished);
  });
</script>

<div class="path" bind:this={element} {...rest}>
  {@render rail()}
  <div class="column">
  <div class="stage" bind:this={box}>
    {#each [selected] as id (id)}
      <div class="stage-panel" data-stage-panel={id} in:arrive={{ from: beside(18) }} out:leave={{ to: beside(-10) }}>
        {@render stage(id)}
      </div>
    {/each}
  </div>
  {@render below?.()}
  </div>
</div>

<style>
  .path { display:grid; grid-template-columns:200px minmax(0, 1fr); gap:var(--space-5); align-items:start; margin-left:-8px; }
  .column { min-width:0; }
  .stage { position:relative; min-width:0; }
  :global(.stage-panel.stage-leaves) { position:absolute; inset:0 0 auto; pointer-events:none; }
  @media (max-width: 720px) { .path { display:block; margin:0; } }
</style>
