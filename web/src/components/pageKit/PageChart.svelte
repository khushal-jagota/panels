<script lang="ts">
 import {getContext,onMount} from 'svelte';
 import type {ManualMeasurementAdapter} from '../../lib/pageKit/manualMeasurements';
 import type {ManualWriteCommand,RequestSession} from '../../lib/pageKit/requestSessions';
 import type {ChartBlock,ChartProjection,MeasureValue,HeadlineStatus} from '../../lib/pageKit/contracts';
 import {PAGE_CONTEXT,type PageContext} from '../../lib/pageKit/context';
 import type {ChartMount,ChartMountInput} from '../../lib/charts/mountChart';
 let {block,supporting=false,inset=false,integrated=false,wide=false,chatSnapshot=false,figure=false,projection,values,pageId,narrow,completed,status,compact=false,manualAdapter,manualSession}:{block:ChartBlock;supporting?:boolean;inset?:boolean;integrated?:boolean;wide?:boolean;chatSnapshot?:boolean;figure?:boolean;values?:MeasureValue[];projection?:ChartProjection;pageId?:string;narrow?:boolean;completed?:boolean;status?:HeadlineStatus;compact?:boolean;manualAdapter?:ManualMeasurementAdapter;manualSession?:RequestSession<ManualWriteCommand>}=$props();
 const context=getContext<PageContext|undefined>(PAGE_CONTEXT);
 let resolvedSession=$derived(manualSession??(block.measure_id?context?.manualSession?.(block.measure_id):undefined));
 let preferenceKey=$derived(`page-chart:${pageId??context?.pageId??'page'}:${block.id}`);
 let arrived=$derived(projection!==undefined||!context?.hasChart||context.hasChart(block.id));
 const plotted=$derived(block.kind==='line'||block.kind==='bar');
 let host:HTMLDivElement;
 let chartMount=$state.raw<ChartMount|null>(null);
 let loadError=$state<string|null>(null);
 let active=false;
 let attempt=0;
 // Reserve vertical space while the chart runtime chunk loads so the page does not jump.
 let reservedHeight=$derived(chartMount||loadError?undefined:(figure?'72px':compact||inset?'140px':'280px'));
 function findChartChunkUrl():string|null{
  if(typeof document==='undefined')return null;
  for(const link of document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"][href*="mountChart"]')){
   if(link.href)return link.href.split('?')[0];
  }
  if(typeof performance!=='undefined'&&typeof performance.getEntriesByType==='function'){
   const entries=performance.getEntriesByType('resource');
   for(let i=entries.length-1;i>=0;i--){
    const name=entries[i].name;
    if(name.includes('mountChart')&&/\.m?js(\?|$)/.test(name))return name.split('?')[0];
   }
  }
  return null;
 }
 async function importChartModule(run:number):Promise<typeof import('../../lib/charts/mountChart')>{
  try{
   return await import('../../lib/charts/mountChart');
  }catch(error){
   if(run>1){
    // WebKit can cache a failed ESM module record per URL; bust the query string on retry.
    const url=findChartChunkUrl();
    if(url)return await import(/* @vite-ignore */ `${url}?retry=${run}`);
   }
   throw error;
  }
 }
 function loadChart():void{
  loadError=null;
  const run=++attempt;
  void importChartModule(run).then(({mountChart})=>{
   if(!active||run!==attempt)return;
   chartMount=mountChart(host);
  }).catch(()=>{
   if(!active||run!==attempt)return;
   loadError='Chart could not load.';
  });
 }
 onMount(()=>{
  active=true;
  loadChart();
  return()=>{active=false;chartMount?.destroy();chartMount=null;};
 });
 $effect(()=>{
  if(!chartMount)return;
  if(!arrived&&(!plotted||figure||block.manual)){chartMount.render({kind:'empty'});return;}
  if(block.manual&&!supporting){
   const input:ChartMountInput={kind:'manual',key:`${pageId??context?.pageId??'page'}:${block.measure_id}:${block.manual.model}`,block,values:values??context?.values??[],narrow:narrow??context?.narrow??false,compact:compact||inset,integrated,preferenceKey,session:resolvedSession,adapter:manualAdapter??(block.measure_id?context?.manualAdapter?.(block.measure_id):undefined)};
   chartMount.render(input);
   return;
  }
  const input:ChartMountInput={kind:'chart',block:supporting?{...block,placement:'supporting'}:block,projection:projection??context?.charts?.[block.id],values:values??context?.values??[],narrow:narrow??context?.narrow??false,preferenceKey,completed:completed??context?.completed,status:status??context?.status,compact:compact||inset,integrated,wide,chatSnapshot,figure,today:context?.statusDate,loading:!arrived};
  chartMount.render(input);
 });
</script>
<div class="chart-host" data-compact={compact} data-chart-id={block.id} data-block-id={block.id} style:min-height={reservedHeight}>
 <div data-chart-surface bind:this={host}></div>
 {#if loadError}
  <div class="quiet-line" role="alert">
   <span>{loadError}</span>
   <button type="button" onclick={loadChart}>Try again</button>
  </div>
 {/if}
</div>
