<script lang="ts">
  /** The small object that says what kind of thing is behind a link. A place has its tile. */
  import { OBJECTS } from "../../lib/linkPreview/objects";
  import type { LinkObject } from "../../lib/linkPreview/describe";
  import DestinationIcon from "../DestinationIcon.svelte";

  let { object }: { object: LinkObject } = $props();
</script>

{#if object === "review" || object === "usage" || object === "settings"}
  <span class="place" data-place={object}><DestinationIcon name={object} /></span>
{:else}
  <svg class="object" viewBox="0 0 48 48" fill="none" aria-hidden="true">{@html OBJECTS[object]}</svg>
{/if}

<style>
  .object { width: 40px; height: 40px; overflow: visible; filter: var(--link-object-shadow); }
  .object :global(.ob-face) { fill: var(--link-object-face); }
  .object :global(.ob-fold), .object :global(.ob-stand) { fill: var(--link-object-fold); }
  .object :global(.ob-soft) { fill: var(--link-object-soft); }
  .object :global(.ob-ink) { fill: var(--tone-strong); }
  .object :global(.ob-line) { stroke: var(--link-object-rule); stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .object :global(.ob-line.thick) { stroke-width: 2.6; }
  .object :global(.ob-dots) { stroke: rgb(255 255 255 / 85%); stroke-width: 2.2; stroke-linecap: round; }
  .place { display: grid; place-items: center; width: 36px; height: 36px; border-radius: var(--radius-md); }
  .place :global(svg) { width: 20px; height: 20px; }
  .place[data-place="review"] { background: var(--place-tile-review); color: var(--place-tile-review-glyph); }
  .place[data-place="usage"] { background: var(--place-tile-usage); color: var(--place-tile-usage-glyph); }
  .place[data-place="settings"] { background: var(--place-tile-settings); color: var(--place-tile-settings-glyph); }
</style>
