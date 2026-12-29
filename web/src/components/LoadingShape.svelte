<script lang="ts">
  import { PICTURE_HEIGHT } from "../lib/pictureSize";

  let { pictures = 0, shape = "page" }: { pictures?: number; shape?: "page" | "image" | "video" } = $props();
</script>

{#snippet landscape()}
  <svg viewBox="0 0 64 48" fill="currentColor">
    <circle cx="45" cy="12" r="6" />
    <path d="M4 40 22 17Q24 14 26 17L38 32 44 26Q46 24 48 26L60 40Q62 44 58 44H6Q2 44 4 40" />
  </svg>
{/snippet}

<span class="loading-shape" class:media={shape !== "page"} aria-hidden="true">
  {#if shape === "video"}
    <span class="film"></span>
  {:else if shape === "image"}
    {@render landscape()}
  {:else}
    <span class="line heading"></span>
    {#if pictures}
      <span class="strip" style:height={`${PICTURE_HEIGHT}px`}>
        {#each Array(Math.min(pictures, 4)) as _}<span class="tile">{@render landscape()}</span>{/each}
      </span>
      <span class="line caption"></span>
    {:else}
      {#each [92, 80, 86, 56] as width}<span class="line" style:width={`${width}%`}></span>{/each}
    {/if}
  {/if}
</span>

<style>
  .loading-shape {
    display:flex; flex-direction:column; gap:14px; padding:16px; height:100%; box-sizing:border-box;
    overflow:hidden; border-radius:8px; background:var(--skeleton-block); color:var(--text-strong);
  }
  .line { height:10px; flex:none; border-radius:var(--radius-sm); background:currentColor; opacity:.09; }
  .heading { width:38%; height:14px; }
  .caption { width:16%; }
  .strip { display:flex; flex:none; gap:10px; }
  .media { position:absolute; inset:0; justify-content:center; align-items:center; padding:0; pointer-events:none; }
  :global([data-media-loaded]) ~ .media,
  :global([data-file-wait]:not([data-file-wait="loading"])) ~ .media,
  :global([data-file-wait]:has([data-file-ring])) ~ .media { display:none; }
  .film { position:absolute; inset:10px; opacity:.12; background:repeating-linear-gradient(90deg,currentColor 0 8px,transparent 8px 16px) top / 100% 6px no-repeat,
    repeating-linear-gradient(90deg,currentColor 0 8px,transparent 8px 16px) bottom / 100% 6px no-repeat; }
  .tile { flex:none; aspect-ratio:1.6; max-width:100%; display:grid; place-items:center; background:var(--skeleton-line); border-radius:8px; }
  svg { width:min(24%, 48px); opacity:.16; }
  /* The space is there at once. A quick load replaces it before the detail lights up. */
  .loading-shape > * { animation:detail-in var(--skeleton-fade) var(--timing-ease) calc(var(--skeleton-fade) * .4) backwards; }
  @keyframes detail-in { from { opacity:0; } }
</style>
