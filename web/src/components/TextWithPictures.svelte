<script lang="ts">
  /** A Markdown text of a proposal, with its pictures and films in a strip under it. */
  import type { Snippet } from "svelte";
  import { textPictures } from "../lib/conversation/messageParts";
  import { pictureOfLink } from "../lib/pictureText";
  import MarkdownBlock from "./MarkdownBlock.svelte";
  import PictureStrip from "./PictureStrip.svelte";

  let { text, words }: {
    text: string;
    /** Draws the words in another way, for example to edit them. */
    words?: Snippet;
  } = $props();
  const lifted = $derived(textPictures(text));
  let strip = $state<PictureStrip>();
  function press(event: MouseEvent): void {
    const index = pictureOfLink(event, lifted.items);
    if (index < 0) return;
    event.preventDefault();
    event.stopPropagation();
    strip?.open(index, (event.target as Element).closest("a"));
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
<div class="text-with-pictures" onclickcapture={press}>
  {#if lifted.text || !lifted.items.length}{#if words}{@render words()}{:else}<MarkdownBlock text={lifted.text} mediaLinksStay />{/if}{/if}
  {#if lifted.items.length}<div class="pictures-of-text"><PictureStrip bind:this={strip} items={lifted.items} /></div>{/if}
</div>

<style>
  .text-with-pictures { display: contents; }
  .pictures-of-text:not(:first-child) { margin-top: 16px; }
</style>
