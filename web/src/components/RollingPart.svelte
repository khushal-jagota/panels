<script lang="ts">
  /** One part of a line. At a new turn its new value rolls in from below, and what stands after it
   *  slides along. */
  import { untrack, type Snippet } from "svelte";
  import { move } from "../lib/motion/engine";
  import { arrive, leave } from "../lib/motion/presence";

  let { value, turn = value, part }: { value: string; turn?: string | number; part?: Snippet<[string]> } = $props();

  let node: HTMLElement;
  let drawn = untrack(() => turn);
  let before = 0;
  $effect.pre(() => { if (turn !== drawn) before = node.getBoundingClientRect().width; });
  $effect(() => {
    if (turn === drawn) return;
    drawn = turn;
    move(node, { width: node.lastElementChild!.getBoundingClientRect().width }, "move", { from: { width: before } });
  });
</script>

<span class="part" bind:this={node}>{#key turn}<span in:arrive={{ from: { opacity: 0, y: 30 } }} out:leave={{ to: { opacity: 0, y: -30 }, timing: "move" }}>{#if part}{@render part(value)}{:else}{value}{/if}</span>{/key}</span>

<style>
  .part { position:relative; display:inline-block; }
  .part > span { display:inline-flex; white-space:pre; vertical-align:top; }
  /* The value that rolls out takes no room. */
  .part > :global([inert]) { position:absolute; left:0; top:0; }
</style>
