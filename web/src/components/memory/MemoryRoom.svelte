<script lang="ts">
  /** The pictures behind the setup of the memory. It gives each `OfficeStep` the same context as `Office`, inside the right pane. */
  import type { Snippet } from "svelte";
  import { fade } from "svelte/transition";
  import { appearance } from "../../lib/appearance.svelte";
  import { provideOffice, type OfficeContext } from "../office/context";
  import { timingProgress } from "../../lib/motion/timings";

  let { scene, lit = false, crowded = false, children }: {
    scene: "memory" | "learn" | "models" | "accounts" | "search" | "off";
    /** The lamps are on. Only the last scene has both. */
    lit?: boolean;
    /** The step needs the room of the picture on a phone. */
    crowded?: boolean;
    children: Snippet;
  } = $props();
  const office = $state<OfficeContext>({ opened: false, back: undefined, backOf: undefined });
  provideOffice(office);
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const FADE = calm ? { duration: 0 } : timingProgress("colour");
  const picture = (name: string) => `/assets/memory-setup/${name}-${appearance.theme === "light" ? "day" : "night"}.webp`;
</script>

<div class="room" data-memory-setup class:crowded in:fade={FADE}>
  {#key scene}
    <div class="scene" aria-hidden="true" transition:fade={FADE}>
      <img src={picture(scene)} alt="" />
      {#if scene === "off"}<img class="lit" class:on={lit} src={picture("on")} alt="" />{/if}
    </div>
  {/key}
  {@render children()}
</div>

<style>
  .room { position: absolute; inset: 0; container-type: size; overflow: clip; background: var(--office-wall); color: var(--tone-primary); font-family: var(--font-ui);
    --tone-strong: var(--office-strong); --tone-secondary: var(--office-secondary); --tone-tertiary: var(--office-tertiary); --accent-error: var(--office-error); }
  /* The step reads these. */
  .room > :global(.step) { --office-left: clamp(28px, 5cqw, 72px); --office-top: max(56px, min(15cqh, 100cqh - 660px)); --words: min(44cqw, 480px); }
  .room > :global(.step.wide) { width: max(var(--words), 410px); }
  .room > :global(.step h1) { font-size: clamp(28px, 3.8cqw, 46px); }
  .room > :global(.step .lead) { max-width: 440px; }
  .room :global(.office-problem) { margin: 0; color: var(--accent-error); font: 14px/21px var(--font-ui); overflow-wrap: anywhere; text-wrap: pretty; }
  .room :global(.office-link) { padding: var(--space-1) 0; border: 0; background: none; color: var(--tone-secondary); font: 13px/20px var(--font-ui); text-decoration: underline; text-decoration-color: color-mix(in srgb, currentColor 45%, transparent); text-underline-offset: 3px; cursor: pointer; }
  .room :global(.office-link:hover) { color: var(--tone-strong); }
  .room :global(.memory-card) { --tone-secondary: var(--office-card-secondary); --tone-tertiary: var(--office-card-secondary); --page-card-pad: 14px; border-radius: var(--radius-lg); background: var(--surface-1); overflow: clip; }
  .scene { position: absolute; right: 0; bottom: 0; width: max(108cqw, 178cqh * .82, 900px); aspect-ratio: 16 / 9; mask-image: linear-gradient(transparent, #000 24%), linear-gradient(90deg, transparent 12%, #000 46%); mask-composite: intersect; }
  img { position: absolute; inset: 0; width: 100%; height: 100%; }
  .lit { opacity: 0; transition: opacity var(--timing-colour-duration) var(--timing-ease); }
  .lit.on { opacity: 1; }
  /* In a small window the words reach the picture, so it starts further right. */
  @container (min-width: 701px) and (max-width: 860px) { .scene { mask-image: linear-gradient(transparent, #000 24%), linear-gradient(90deg, transparent 44%, #000 72%); } }
  @container (max-width: 700px) {
    .room > :global(.step), .room > :global(.step.wide) { --office-top: 56px; --words: calc(100cqw - 2 * var(--office-left)); width: var(--words); }
    .scene { right: -12px; width: 620px; }
    .crowded .scene { display: none; }
  }
  @media (prefers-reduced-motion: reduce) { .lit { transition: none; } }
</style>
