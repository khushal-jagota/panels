<script lang="ts">
  /** The first words of The Boss. They come when the light goes up. */
  import { fade } from "svelte/transition";
  import { timingProgress } from "../../lib/motion/timings";
  import Button from "../Button.svelte";
  import OfficeStep from "./OfficeStep.svelte";

  let { lit, onnext }: { lit: boolean; onnext: () => void } = $props();
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const FADE = calm ? { duration: 0 } : timingProgress("state");
</script>

{#if lit}
  <div in:fade={FADE}>
    <OfficeStep name="hello" title="I'm The Boss." lead="Tell me what you want done. I give out the work, and I come back when I need you.">
      {#snippet buttons()}<Button variant="primary" onclick={onnext}>Set up</Button>{/snippet}
    </OfficeStep>
  </div>
{/if}
