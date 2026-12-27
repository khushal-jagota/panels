<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { ReviewMessageItem } from '../lib/types';
  import { linkLabels } from '../lib/markdownLinks';
  import ReviewTopLine from './ReviewTopLine.svelte';
  let { item, onSkip, busy=false, children }: { item:ReviewMessageItem; onSkip:()=>void; busy?:boolean; children:Snippet } = $props();
</script>

<ReviewTopLine card={{ item, onSkip, skipDisabled: busy, openDisabled: busy }} />
<!-- The top line already names a Manager or the Chief. -->
{#if item.owner_kind === 'ticket'}
  <div class="review-page-head"><h1 class="review-ticket-title" data-page-title>{linkLabels(item.title)}</h1></div>
{/if}
{@render children()}
