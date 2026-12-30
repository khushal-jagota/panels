import type {Block,ChartProjection,PageReadingsResponse,PageDocument} from './contracts';
import {shownRange} from '../charts/presentation';

export type ChartPart=PageReadingsResponse&{parts?:number;chart_ids?:string[]};

export function chosenRanges(preferencePrefix:string):Record<string,string>{
 const chosen:Record<string,string>={};
 try{
  for(let index=0;index<sessionStorage.length;index++){
   const key=sessionStorage.key(index);
   if(!key?.startsWith(preferencePrefix))continue;
   const range=shownRange(JSON.parse(sessionStorage.getItem(key)??'null')?.range);
   if(range)chosen[key.slice(preferencePrefix.length)]=range;
  }
 }catch{}
 return chosen;
}

/**
 * chart_ranges must be sent even when empty, because the server uses it to know the client reads
 * ranges.
 */
export function partPath(pagePath:string,part:number,ranges:Record<string,string>):string{
 return `${pagePath}/readings?part=${part}&chart_ranges=${encodeURIComponent(JSON.stringify(ranges))}`;
}

const ORDER=['week','month','all','daily','weekly','monthly'];
type Merged=PageReadingsResponse&{covered:Set<string>};
const made=new WeakMap<object,{inputs:object[];dataset:string|undefined;merged:ChartProjection}>();
function mergeChart(inputs:{projection:ChartProjection;part:ChartPart}[],dataset:string|undefined):ChartProjection{
 const sources=inputs.flatMap(input=>[input.projection,input.part]),known=made.get(inputs[0]!.projection);
 if(known&&known.dataset===dataset&&known.inputs.length===sources.length&&known.inputs.every((item,index)=>item===sources[index]))return known.merged;
 let merged=inputs[0]!.projection;
 if(merged.kind==='category'){
  const ranges=inputs.flatMap(input=>input.projection.kind==='category'?input.projection.ranges:[]);
  const results=dataset===undefined?[]:inputs.flatMap(input=>(input.part.dataset_results??[]).filter(item=>item.dataset_id===dataset));
  merged={...merged,ranges:ranges.filter((range,index)=>ranges.findIndex(item=>item.id===range.id)===index).sort((a,b)=>ORDER.indexOf(a.id)-ORDER.indexOf(b.id)),
   dataset_results:[...new Map(results.map(item=>[item.date,item])).values()].sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:0)};
 }
 made.set(inputs[0]!.projection,{inputs:sources,dataset,merged});
 return merged;
}
function stable<T>(next:T[],previous:T[]|undefined):T[]{
 return previous&&previous.length===next.length&&previous.every((item,index)=>item===next[index])?previous:next;
}
export function mergeParts(parts:ReadonlyArray<ChartPart|undefined>,datasetOf:(chartId:string)=>string|undefined,previous?:Merged):Merged|undefined{
 const first=parts[0];
 if(!first)return undefined;
 const inputs=new Map<string,{projection:ChartProjection;part:ChartPart}[]>(),covered=new Set<string>();
 const values=new Map<string,PageReadingsResponse['values'][number]>(),sources=new Map<string,PageReadingsResponse['sources'][number]>();
 for(const part of parts){
  if(!part)continue;
  for(const id of part.chart_ids??[])covered.add(id);
  for(const value of part.values)values.set(`${value.measure_id}|${value.date}`,value);
  for(const source of part.sources)sources.set(source.source_id,source);
  for(const [id,projection] of Object.entries(part.charts))inputs.set(id,[...(inputs.get(id)??[]),{projection,part}]);
 }
 const charts:Record<string,ChartProjection>={};
 for(const [id,list] of inputs)charts[id]=mergeChart(list,datasetOf(id));
 return {...first,charts,values:stable([...values.values()],previous?.values),sources:stable([...sources.values()],previous?.sources),dataset_results:[],covered};
}

export function chartDatasets(page:Pick<PageDocument,'blocks'>|null|undefined):Map<string,string>{
 const found=new Map<string,string>();
 const visit=(blocks:Block[])=>{for(const block of blocks){
  if(block.type==='chart'&&block.binding?.kind==='dataset')found.set(block.id,block.binding.dataset_id);
  const body=block as {blocks?:Block[];views?:{blocks:Block[]}[]};
  if(body.blocks)visit(body.blocks);
  for(const view of body.views??[])visit(view.blocks);
 }};
 if(page)visit(page.blocks);
 return found;
}
