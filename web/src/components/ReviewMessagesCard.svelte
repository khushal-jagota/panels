<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { ReviewMessageItem } from '../lib/types';
  import { linkLabels } from '../lib/markdownLinks';
  import ReviewHead from './ReviewHead.svelte';
  import ReviewTopLine from './ReviewTopLine.svelte';
  let { item, onSkip, busy=false, part, children }: { item:ReviewMessageItem; onSkip:()=>void; busy?:boolean; part?:string; children:Snippet } = $props();
</script>

<ReviewTopLine card={{ item, onSkip, skipDisabled: busy, openDisabled: busy }} />
<ReviewHead recap={item.recap} {part}>
  {#snippet title()}<h1 class="review-ticket-title" data-page-title>{linkLabels(item.title)}</h1>{/snippet}
</ReviewHead>
{@render children()}
