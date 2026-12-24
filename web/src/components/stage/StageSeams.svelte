<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { move } from "../../lib/motion/engine";
  import { colourStep, PULSE_DELAY_MS, pulseKeyframes, pulseTiming, reducedMotion, reviewCardLanded, reviewSeams, SEAM_PULSE_STEP, seamTarget, type ReviewSeamView, type SeamTarget } from "../../lib/stage/seams";

  let { colour }: {
    colour: string | null;
  } = $props();

  let host = $state<HTMLDivElement | null>(null);
  let baseLayer = $state<HTMLDivElement | null>(null);
  let pulseLayer = $state<HTMLDivElement | null>(null);
  let review = $state.raw<ReviewSeamView>(reviewSeams.current());

  function sheet(layer: HTMLElement, background: string, opacity: number, underneath = false): HTMLDivElement {
    const node = document.createElement("div");
    node.className = "stage-seam-sheet";
    node.style.backgroundColor = background;
    node.style.opacity = String(opacity);
    if (underneath) layer.prepend(node); else layer.append(node);
    return node;
  }

  function fadeAway(node: HTMLElement): void {
    if (reducedMotion()) { node.remove(); return; }
    const from = { opacity: Number(getComputedStyle(node).opacity) };
    void move(node, { opacity: 0 }, "colour", { from, hold: true }).finished.then(() => node.remove());
  }

  let settled: { target: SeamTarget; node: HTMLElement } | null = null;
  function settle(target: SeamTarget): void {
    if (!baseLayer) return;
    if (settled && settled.target.colour === target.colour && settled.target.step === target.step) return;
    const previous = settled?.node ?? null;
    const background = target.colour ? colourStep(target.colour, target.step) : "var(--stage-ground)";
    const node = sheet(baseLayer, background, 1, true);
    node.dataset.seamColour = target.colour ? `${target.colour}-${target.step}` : "ground";
    settled = { target, node };
    if (previous) fadeAway(previous);
  }

  let pulseSheets: HTMLElement[] = [];
  function pulse(colour: string): void {
    if (!pulseLayer || reducedMotion()) return;
    const timing = pulseTiming(host!);
    for (const old of pulseSheets) setTimeout(() => old.remove(), PULSE_DELAY_MS + timing.in);
    const node = sheet(pulseLayer, colourStep(colour, SEAM_PULSE_STEP), 0);
    pulseSheets = [node];
    const done = () => { node.remove(); pulseSheets = pulseSheets.filter((sheet) => sheet !== node); };
    node.animate(pulseKeyframes(timing), { duration: timing.total, delay: PULSE_DELAY_MS, fill: "both" }).finished.then(done, done);
  }

  let shownReview: ReviewSeamView = reviewSeams.current();
  $effect(() => {
    const view = review;
    const target = seamTarget(colour, view);
    if (!baseLayer) return;
    untrack(() => {
      const landed = reviewCardLanded(shownReview, view);
      shownReview = view;
      if (target) settle(target);
      if (landed) pulse(landed);
    });
  });

  onMount(() => reviewSeams.subscribe((next) => { review = next; }));
</script>

<div class="stage-seams" aria-hidden="true" bind:this={host} data-stage-seams>
  <div bind:this={baseLayer} data-seams-layer="tint"></div>
  <div bind:this={pulseLayer} data-seams-layer="pulse"></div>
</div>

<style>
  .stage-seams { position:absolute; inset:0; z-index:-1; pointer-events:none; overflow:hidden; opacity:var(--frame-strength); transition:opacity var(--timing-colour-duration) var(--timing-ease); }
  @media (prefers-reduced-motion:reduce) { .stage-seams { transition:none; } }
  .stage-seams > div, .stage-seams :global(.stage-seam-sheet) { position:absolute; inset:0; }
  @media (max-width:720px) { .stage-seams { display:none; } }
</style>
