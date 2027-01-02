<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { NavigationReviewPageItem } from '../lib/types';
  import type { PageMenuEntry } from '../lib/pageHeader/contracts';

  import { mutateJson } from '../lib/mutate';
  import ReviewHead from './ReviewHead.svelte';
  import ReviewTopLine from './ReviewTopLine.svelte';
  import InlineEdit from './InlineEdit.svelte';
  let {item,onSkip,onSaveTitle,busy=false,part,menu=[],children}:{item:NavigationReviewPageItem;onSkip:()=>void;onSaveTitle?:(title:string)=>Promise<unknown>;busy?:boolean;part?:string;menu?:PageMenuEntry[];children:Snippet}=$props();
  async function saveTitle(title:string):Promise<unknown> {
    return mutateJson(`/api/tickets/${item.owner_id}`,{method:'PATCH',body:{title}});
  }
</script>
<div data-review-ticket-card data-review-item-type="ticket" data-ticket-id={item.owner_id}>
  <ReviewTopLine card={{ item, onSkip, skipDisabled: busy, menu }} />
  <ReviewHead recap={item.recap} {part}>
    {#snippet title()}<div class="review-ticket-title" data-page-title><InlineEdit value={item.title} placeholder="Untitled" onSave={onSaveTitle ?? saveTitle}/></div>{/snippet}
  </ReviewHead>
  {@render children()}
</div>
