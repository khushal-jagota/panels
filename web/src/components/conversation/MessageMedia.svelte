<script lang="ts">
  /** The pictures and videos that stand together in a message: one in its own frame, or a grid. */
  import type { MediaItem } from "../../lib/conversation/messageParts";
  import MessageMediaTile from "./MessageMediaTile.svelte";

  const MOST_TILES = 4;
  let { items, backdrops, onOpen }: {
    items: readonly MediaItem[];
    backdrops?: ReadonlyMap<number, string>;
    onOpen: (item: MediaItem, from: HTMLElement) => void;
  } = $props();
  const backdropOf = (item: MediaItem) => item.at === null ? undefined : backdrops?.get(item.at);
</script>

{#if items.length === 1}
  <MessageMediaTile item={items[0]} backdrop={backdropOf(items[0])} {onOpen} />
{:else}
  <div class="message-media-grid" data-message-media-grid={Math.min(items.length, MOST_TILES)}>
    {#each items.slice(0, MOST_TILES) as item, index (index)}
      <MessageMediaTile {item} backdrop={backdropOf(item)} {onOpen} inGrid
        more={index === MOST_TILES - 1 ? items.length - MOST_TILES : 0} />
    {/each}
  </div>
{/if}

<style>
  .message-media-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--msg-part-gap);
    width: var(--msg-box-w);
    max-width: 100%;
    --message-media-shape: 4 / 3;
  }
  .message-media-grid > :global(*) { --message-media-radius: 10px; }
  .message-media-grid[data-message-media-grid="2"] { --message-media-shape: 1; }
  .message-media-grid[data-message-media-grid="3"] > :global(:first-child) { grid-column: 1 / -1; --message-media-shape: 2 / 1; }
  /* The outer corners of the grid are the corners of one picture. */
  .message-media-grid { border-radius: var(--msg-radius); overflow: hidden; }
</style>
