<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { NavigationReviewTicketItem } from '../lib/types';

  import { mutateJson } from '../lib/mutate';
  import ReviewHead from './ReviewHead.svelte';
  import ReviewTopLine from './ReviewTopLine.svelte';
  import InlineEdit from './InlineEdit.svelte';
  let {item,onSkip,busy=false,part,children}:{item:NavigationReviewTicketItem;onSkip:()=>void;busy?:boolean;part?:string;children:Snippet}=$props();
  async function saveTitle(title:string):Promise<unknown> {
    return mutateJson(`/api/tickets/${item.ticket_id}`,{method:'PATCH',body:{title}});
  }
</script>
<div data-review-ticket-card data-review-item-type="ticket" data-ticket-id={item.ticket_id}>
  <ReviewTopLine card={{ item, onSkip, skipDisabled: busy }} />
  <ReviewHead recap={item.recap} {part}>
    {#snippet title()}<div class="review-ticket-title" data-page-title><InlineEdit value={item.title} placeholder="Untitled" onSave={saveTitle}/></div>{/snippet}
  </ReviewHead>
  {@render children()}
</div>
