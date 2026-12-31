import {createQueries} from '@tanstack/svelte-query';
import { createQuery } from '../createQuery';
import {versionedJsonQuery} from '../queryCatalogue';
import type {PageDocument} from './contracts';
import {chartDatasets,chosenRanges,mergeParts,partPath,type ChartPart} from './chartParts';
import {refreshAtBoundary} from './presentation';

/** The numbers of all charts on a page, in parts. They follow the data and the day by themselves. */
export function createPageReadings(source:{
 pageId:()=>string;
 queryKey:()=>readonly unknown[];
 /** The address of the page. Its readings stand below it. */
 path:()=>string;
 page:()=>Pick<PageDocument,'blocks'>|null|undefined;
}){
 const ranges=$derived(chosenRanges(`page-chart:${source.pageId()}:`));
 const first=createQuery(()=>versionedJsonQuery<ChartPart>([...source.queryKey(),0,ranges],partPath(source.path(),0,ranges)));
 let background=$state(false);
 $effect(()=>{if(first.data&&source.page()!==undefined&&!background){const frame=requestAnimationFrame(()=>requestAnimationFrame(()=>{background=true;}));return()=>cancelAnimationFrame(frame);}});
 const rest=createQueries(()=>({queries:Array.from({length:background?Math.max(0,(first.data?.parts??1)-1):0},(_,index)=>
  versionedJsonQuery<ChartPart>([...source.queryKey(),index+1,ranges],partPath(source.path(),index+1,ranges))),
  combine:results=>({data:results.map(result=>result.data),error:results.find(result=>result.error)?.error,refetch:()=>{for(const result of results)void result.refetch();}})}));
 const datasets=$derived(chartDatasets(source.page()));
 const data=$derived(mergeParts([first.data,...rest.data],id=>datasets.get(id)));
 $effect(()=>{if(data)return refreshAtBoundary(data.next_refresh_at,()=>{void first.refetch();rest.refetch();});});
 return {get data(){return data;},get error(){return first.error??rest.error;}};
}
