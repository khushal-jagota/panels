<script lang="ts">
  import { onDestroy } from "svelte";
  import Button from "../Button.svelte";

  /* Asks once more, in place, before it removes something. */
  let { label, question, busy, armed = $bindable(false), onconfirm }: { label: string; question: string; busy?: string | null; /** It asks now. */ armed?: boolean; onconfirm: () => void } = $props();
  /** A long question needs more time to read. */
  const calmMs = $derived(Math.max(4000, question.length * 100));
  let timer: ReturnType<typeof setTimeout> | undefined;
  function calm(): void { clearTimeout(timer); armed = false; }
  function press(): void {
    if (armed) { calm(); onconfirm(); return; }
    armed = true;
    timer = setTimeout(calm, calmMs);
  }
  onDestroy(calm);
</script>

<span class="danger" class:armed><Button variant="ghost" disabled={!!busy} onclick={press} onblur={calm}>{busy || (armed ? question : label)}</Button></span>

<style>
  .danger { display:flex; margin-right:calc(-1 * var(--button-pad-x)); }
  .danger :global(.button:not(:disabled)) { color:var(--accent-error) !important; }
  .danger.armed { min-width:0; margin-right:0; }
  .danger.armed :global(.button) { flex:0 1 auto; height:auto; min-height:var(--button-height); padding-block:var(--space-1); line-height:1.3; white-space:normal; background:color-mix(in srgb, var(--accent-error) 14%, transparent); }
</style>
