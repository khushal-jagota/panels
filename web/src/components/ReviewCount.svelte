<script lang="ts">
  /** The count of cards left, behind the card and on its page. */
  import { onMount } from "svelte";
  import { colourStep, PULSE_DELAY_MS, pulseKeyframes, pulseTiming, reducedMotion, reviewCardLanded, reviewSeams, seamTarget, SEAM_PULSE_STEP, type ReviewSeamView } from "../lib/stage/seams";

  let { left, view }: {
    /** Cards left in this pass, the shown one included. */
    left: number;
    view: ReviewSeamView;
  } = $props();

  let digit: HTMLSpanElement;
  // Read as the card is drawn: the page tells the seams about this card right after.
  const before = reviewSeams.current();
  const target = $derived(seamTarget(null, view));

  // The digit pulses with the seams as its card lands.
  onMount(() => {
    const landed = reviewCardLanded(before, view);
    if (!landed || reducedMotion()) return;
    const timing = pulseTiming(digit);
    const peak = colourStep(landed, SEAM_PULSE_STEP);
    const frames = pulseKeyframes(timing).map(({ opacity, ...frame }) => ({
      ...frame, backgroundColor: opacity ? peak : "var(--review-count-ink)",
    }));
    digit.animate(frames, { duration: timing.total, delay: PULSE_DELAY_MS });
  });
</script>

<div class="review-count" data-review-count style:--review-count-ink={target?.colour ? colourStep(target.colour, target.step) : null}>
  <span class="review-count-digit" bind:this={digit}>{left}</span>
</div>

<style>
  .review-count { position:absolute; right:22px; top:58px; width:72px; height:104px; }
  /* Heavy condensed digits with a fine hatch cut into their ink. */
  .review-count-digit { position:absolute; right:0; top:-20px; line-height:1;
    font-family:"Archivo Folio", var(--font-ui); font-weight:900; font-size:132px; letter-spacing:-.02em; font-variant-numeric:tabular-nums;
    background-color:var(--review-count-ink, var(--stage-ground)); background-image:repeating-linear-gradient(-58deg, rgb(0 0 0 / 0) 0 3px, rgb(0 0 0 / .5) 3px 4.5px);
    -webkit-background-clip:text; background-clip:text; color:transparent; }
</style>
