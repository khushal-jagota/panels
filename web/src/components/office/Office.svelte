<script lang="ts">
  /** The office behind every setup step. docs/setup-office.md says how a step uses it. */
  import { onMount, type Snippet } from "svelte";
  import { fade, type TransitionConfig } from "svelte/transition";
  import { appearance } from "../../lib/appearance.svelte";
  import { ease, timingProgress, TIMINGS } from "../../lib/motion/timings";
  import { provideOffice, type OfficeContext } from "./context";
  import { goBack } from "./stepBack";

  let { children, lightDown = false, fadesIn = false, chair, picked = false, status, page }: {
    /** One `OfficeStep` at a time. */
    children: Snippet;
    /** The light in the office goes down, as it does while an install runs. */
    lightDown?: boolean;
    /** The office opens over the app. Leave it out on a page that starts with the office. */
    fadesIn?: boolean;
    /** The live Boss, drawn at `size` pixels. He takes the chair when `picked` is true. */
    chair?: Snippet<[size: number]>;
    picked?: boolean;
    /** A quiet line next to Back. */
    status?: Snippet;
    /** The app's page. When the office goes, the picture shrinks to it. Without it, the office fades. */
    page?: () => Element | null;
  } = $props();

  const office = $state<OfficeContext>({ opened: false, back: undefined, backOf: undefined });
  provideOffice(office);
  let boss = $state<HTMLImageElement>();
  let pictureReady = $state(false);
  let shown = $state(false);
  onMount(() => { void boss?.decode().catch(() => undefined).then(() => { pictureReady = true; }); });
  // The Mac app holds a picture over a new page until this one has drawn (desktop/src/held_picture.ts).
  $effect(() => {
    if (pictureReady && office.opened) requestAnimationFrame(() => requestAnimationFrame(() => { shown = true; }));
  });

  const FADE = timingProgress("state");
  const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const still = <T extends TransitionConfig>(timing: T): T => (calm() ? { ...timing, duration: 0 } : timing);
  const picture = (name: "boss" | "chair") => `/assets/setup-office/${name}-${appearance.theme === "light" ? "day" : "night"}.webp`;
  let width = $state(0), height = $state(0);
  // A new size paints the avatar again, so it follows the window in steps.
  const chairSize = $derived(Math.round((Math.max(width, height * 1.791) * 0.173) / 8) * 8);

  function leave(node: HTMLElement): TransitionConfig {
    const target = page?.()?.getBoundingClientRect();
    if (!target) return still(FADE);
    const from = node.getBoundingClientRect();
    const move = TIMINGS.move.duration * 1000, total = move + TIMINGS.colour.duration * 1000;
    const edges = [target.top - from.top, from.right - target.right, from.bottom - target.bottom, target.left - from.left];
    return still({ duration: total, css: (_, gone) => {
      const at = gone * total, shrunk = ease(Math.min(1, at / move)), faded = ease(Math.max(0, (at - move) / (total - move)));
      return `clip-path:inset(${edges.map(edge => `${edge * shrunk}px`).join(" ")} round calc(var(--radius-lg) * ${shrunk}));opacity:${1 - faded}`;
    } });
  }
</script>

<div class="office" data-office={shown ? "shown" : "opens"} bind:clientWidth={width} bind:clientHeight={height} in:fade|global={fadesIn ? still(FADE) : { duration: 0 }} out:leave|global>
  <div class="room">
    <div class="picture" data-avatar-gaze aria-hidden="true">
      {#if chair}<img src={picture("chair")} alt="" />{/if}
      <img bind:this={boss} class="swaps" class:off={chair && picked} src={picture("boss")} alt="" />
      <svg class:on={lightDown} viewBox="0 0 900 503"><path d="M436 99 496 36V483L436 425ZM512 29H893V489H512Z" /></svg>
      {#if chair}
        <span class="chair swaps" class:off={!picked}>{#key chairSize}{@render chair(chairSize)}{/key}</span>
        <!-- The desk again, over the live Boss, so that each character sits behind it. -->
        <img class="desk swaps" class:off={!picked} src={picture("chair")} alt="" />
      {/if}
    </div>
    <div class="window-top" aria-hidden="true"></div>
    <div class="top-line">
      {#if office.back}
        {@const back = office.back}
        <button type="button" class="button button--ghost back" transition:fade={still(FADE)} onclick={() => goBack(back)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5.5 8.5 12l6.5 6.5" /></svg>Back</button>
      {/if}
      {@render status?.()}
    </div>
    {@render children()}
  </div>
</div>

<style>
  .office { position: fixed; inset: 0; z-index: var(--office-layer); container-type: size; overflow: clip; background: var(--office-wall); color: var(--tone-primary); font-family: var(--font-ui);
    --tone-strong: var(--office-strong); --tone-secondary: var(--office-secondary); --tone-tertiary: var(--office-tertiary); --accent-error: var(--office-error); }
  /* The picture covers the window, and its glass keeps the right side in view. A focus must not scroll it, so it clips. */
  .room { position: absolute; inset: 0; overflow: clip;
    --picture-width: max(100cqw, 179.1cqh);
    --picture-left: calc((100cqw - var(--picture-width)) * .72);
    --wall: calc(.475 * var(--picture-width) + var(--picture-left));
    --office-left: clamp(28px, 4.4vw, 64px);
    --office-top: max(98px, min(20cqh, 100cqh - 712px));
    --glass-gap: 96px;
    --words: max(230px, var(--wall) - var(--glass-gap)); }
  @container (max-width: 1100px) { .room { --glass-gap: 56px; } }
  .picture, .picture > * { position: absolute; }
  .picture { inset: 0; overflow: clip; }
  img, .picture svg { top: 50%; left: var(--picture-left); width: var(--picture-width); max-width: none; transform: translateY(-50%); }
  img { min-height: 100%; object-fit: cover; object-position: right bottom; }
  .picture svg { fill: var(--office-dark); filter: blur(1px); opacity: 0; transition: opacity var(--timing-colour-duration) var(--timing-ease); }
  .picture svg.on { opacity: 1; }
  .swaps { transition: opacity var(--timing-state-duration) var(--timing-ease); }
  .swaps.off { opacity: 0; }
  .chair { left: calc(.8056 * var(--picture-width) + var(--picture-left) - .0865 * var(--picture-width)); top: calc(50cqh + .303 * var(--picture-width) / 1.791 - .173 * var(--picture-width)); }
  :global(:root:not([data-theme="light"])) .chair { filter: brightness(.8); }
  .desk { clip-path: polygon(56.11% 76.41%, 57.78% 75.93%, 70.67% 75.93%, 72.11% 75.55%, 72.67% 74.06%, 73.83% 73.94%, 74.11% 75.02%, 74.94% 75.12%, 75.11% 75.55%, 75.78% 75.55%, 76% 75.97%, 85.64% 76.11%, 85.67% 75.81%, 87.76% 72.95%, 93.83% 73.17%, 93.89% 76.33%, 97.78% 76.61%, 99.22% 79.59%, 99.22% 99.89%, 56.11% 99.89%); }
  .window-top { position: absolute; inset: 0 0 auto; height: var(--window-top-row); -webkit-app-region: drag; }
  .top-line { position: absolute; z-index: 1; left: calc(var(--office-left) - 9px); top: calc(var(--office-top) - 46px); display: flex; align-items: center; gap: var(--space-2); height: 32px; }
  .back { height: 32px; padding: 0 var(--space-3) 0 6px; gap: 3px; color: var(--office-tertiary); }
  .back svg { width: 15px; height: 15px; fill: none; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; stroke-linejoin: round; }
  .office :global(.office-link) { display: block; width: fit-content; margin: var(--space-3) 0 0; padding: var(--space-1) 0; border: 0; background: none; color: var(--tone-secondary); font: 13px/20px var(--font-ui); text-align: left; text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 45%, transparent); text-underline-offset: 3px; cursor: pointer; }
  .office :global(.office-link:hover) { color: var(--tone-strong); }
  .office :global(.office-problem) { margin: 0; color: var(--accent-error); font: 15px/22px var(--font-ui); overflow-wrap: anywhere; text-wrap: pretty; }
  .office :global(.office-problem a) { color: inherit; text-underline-offset: .2em; }
  /* The chosen card of a set. The app's own held look is see-through, and the picture shows through it. */
  .office :global([role="radio"]) { --key-held: linear-gradient(var(--surface-selected), var(--surface-selected)), var(--surface-1); --key-held-shadow: 0 0 0 2px var(--tone-strong); }
  /* The Mac window is never this narrow. A browser is: the words then stand on the plain wall. */
  @container (max-width: 899px) {
    .picture { display: none; }
    .room { --words: calc(100cqw - 2 * var(--office-left)); }
  }
  @media (prefers-reduced-motion: reduce) { .picture svg, .swaps { transition: none; } }
</style>
