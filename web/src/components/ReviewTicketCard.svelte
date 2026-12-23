<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { NavigationReviewTicketItem } from '../lib/types';

  import { mutateJson } from '../lib/mutate';
  import { workspaceAddress } from '../lib/workspaceAddress';
  import ReviewTopLine from './ReviewTopLine.svelte';
  import InlineEdit from './InlineEdit.svelte';
  let {item,onSkip,busy=false,children}:{item:NavigationReviewTicketItem;onSkip:()=>void;busy?:boolean;children:Snippet}=$props();
  async function saveTitle(title:string):Promise<unknown> {
    return mutateJson(`/api/tickets/${item.ticket_id}`,{method:'PATCH',body:{title}});
  }
</script>
<div data-review-ticket-card data-review-item-type="ticket" data-ticket-id={item.ticket_id}>
  <ReviewTopLine card={{ item, href: workspaceAddress({kind:'ticket',id:item.ticket_id}), onSkip, skipDisabled: busy }} />
  <div class="review-ticket-heading review-page-head"><div class="review-ticket-heading-main">
    <div class="review-ticket-title" data-page-title><InlineEdit value={item.title} placeholder="Untitled" onSave={saveTitle}/></div>
  </div></div>
  {@render children()}
</div>
