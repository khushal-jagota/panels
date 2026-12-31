<script lang="ts">
 import {setContext} from 'svelte';
 import { createQuery } from '../../lib/createQuery';
 import type {ManagerPrincipal} from '../../lib/types';
 import {PAGE_CONTEXT,type PageContext} from '../../lib/pageKit/context';
 import {holderPageQuery,holderPagePath,createHolderEditor} from '../../lib/pageKit/holderEditing';
 import {createPageRequestSessions} from '../../lib/pageKit/requestSessions';
 import {createPageContext} from '../../lib/pageKit/pageContext';
 import {blockScroll,scrollToBlock} from '../../lib/pageKit/blockScroll.svelte';
 import {createPageReadings} from '../../lib/pageKit/pageReadings.svelte';
 import {standsAboveTickets} from '../../lib/actionButtons/place';
 import PageDocument from './PageDocument.svelte';
 import ErrorLine from '../ErrorLine.svelte';
 import { shownReadError } from '../../lib/connectionSign';
 let {holder}:{holder:ManagerPrincipal}=$props();
 let width=$state(0);
 let narrow=$derived(width<=640);
 const page=createQuery(()=>holderPageQuery(holder));
 let ownerId=$derived(`holder:${holder.kind}:${holder.id}`);
 const readings=createPageReadings({pageId:()=>ownerId,queryKey:()=>['holder-readings',holder.kind,holder.id],path:()=>holderPagePath(holder),page:()=>page.data?.page});
 let root=$state<HTMLDivElement|null>(null);
 $effect(()=>{const request=blockScroll.request;if(!request||request.holder!==ownerId||!root||!page.data?.page)return;return scrollToBlock(root,request.blockId,()=>{if(blockScroll.request===request)blockScroll.request=null;});});
 let editor=$derived(createHolderEditor(holder));
 const sessions=createPageRequestSessions();
 setContext<PageContext>(PAGE_CONTEXT,createPageContext({
  pageId:()=>ownerId,
  page:()=>page.data?{revision:page.data.page_revision,completed:false,status:'neutral',status_date:readings.data?.status_date}:undefined,
  readings:()=>readings.data,narrow:()=>narrow,sessions:()=>sessions,
 },{
  hasChart:blockId=>readings.data?.covered.has(blockId)??false,
  subscribeWriting:listener=>editor.subscribeWriting(listener),
  updateBlock:(id,update,revision)=>editor.updateBlock(id,update,revision),
  manualSession:measureId=>sessions.manual(ownerId,measureId)
 }));
</script>
<div bind:clientWidth={width} bind:this={root} data-holder-page={ownerId}>
 {#if shownReadError(page.error, page.data !== undefined)}<ErrorLine error={page.error}/>{/if}
 {#if shownReadError(readings.error, readings.data !== undefined)}<ErrorLine error={readings.error}/>{/if}
 {#if page.data?.page}<PageDocument document={{...page.data.page,blocks:page.data.page.blocks.filter(block=>!standsAboveTickets(block))}} showHeader={false}/>{/if}
</div>
