<script lang="ts">
  import type { Snippet } from 'svelte';
  /** The page of a Manager or The Boss: the top line and the head once, and the parts below them. */
  import type { ReviewAskItem, ReviewMessageItem } from '../lib/types';
  import { linkLabels } from '../lib/markdownLinks';
  import ReviewHead from './ReviewHead.svelte';
  import ReviewTopLine from './ReviewTopLine.svelte';
  let { item, onSkip, busy=false, part, children }: { item:ReviewMessageItem|ReviewAskItem; onSkip:()=>void; busy?:boolean; part?:string; children:Snippet } = $props();
</script>

<ReviewTopLine card={{ item, onSkip, skipDisabled: busy, openDisabled: busy }} />
<ReviewHead recap={item.recap} {part}>
  {#snippet title()}<h1 class="review-ticket-title" data-page-title>{linkLabels(item.title)}</h1>{/snippet}
</ReviewHead>
{@render children()}
