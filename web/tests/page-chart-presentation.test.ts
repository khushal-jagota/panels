import {describe,it,expect,vi} from 'vitest';
import {calendarDayText} from '../src/lib/calendarDay';
import {chartData,hasDateAxis,chartHeadline,chartTone,comparisonText,missingReadingText,figureNote,readingSuffix,formatReading,formatTrimmedReading,formatAxisTick,inspectedReading,hasWholeAxis,measureHeadlineLabel,frameDays,chartWeeks} from '../src/lib/charts/presentation';
import {mergeParts,type ChartPart} from '../src/lib/pageKit/chartParts';
import {roundTop} from '../src/lib/charts/components/bar-chart';
import {updatePageBlock,deadlineTone,deadlineColor} from '../src/lib/pageKit/presentation';
import type {ChartBlock,MeasureValue,Block} from '../src/lib/pageKit/contracts';
const chart:ChartBlock={type:'chart',id:'balance',kind:'line',placement:'primary',measure_id:'balance',target:0,direction:'atleast',format:{prefix:'€',decimals:2}};
const value=(date:string,quantity:number|null):MeasureValue=>({date,measure_id:'balance',value:quantity,definition_revision:1,status:quantity===null?'missing_input':'value',inputs:[],missing_inputs:[],query_start_at:null,query_end_at:null,limitation:null,coverage_status:'not_applicable',coverage_reasons:[]});
describe('page charts',()=>{
 it('keeps signed fractional corrections, final gaps and dated reference paths',()=>{
  const data=chartData({...chart,reference:[{date:'2026-10-01',value:-10},{date:'2026-10-03',value:10}]},[value('2026-10-01',-4.25),value('2026-10-02',-8.5),value('2026-10-03',null)],'all');
  for(const point of data){
   const day=new Date(point.key+'T12:00:00Z');
   const label=day.toLocaleDateString(undefined,{month:'short',day:'numeric',timeZone:'UTC'});
   expect([point.label,point.axisLabel]).toEqual([label,label]);
   expect(calendarDayText(point.key,{year:'numeric'})).toBe(day.toLocaleDateString(undefined,{year:'numeric',timeZone:'UTC'}));
  }
  expect(calendarDayText('unknown')).toBe('unknown');
  // A chart of 90 days makes one date format, not one for each bar.
  let made=0;
  const real=Intl.DateTimeFormat;
  Intl.DateTimeFormat=class extends real{constructor(...given:ConstructorParameters<typeof Intl.DateTimeFormat>){super(...given);made++;}} as typeof Intl.DateTimeFormat;
  for(let i=1;i<=90;i++)calendarDayText(`2026-${String(1+i%12).padStart(2,'0')}-${String(1+i%28).padStart(2,'0')}`,{day:'2-digit'});
  Intl.DateTimeFormat=real;
  expect(made).toBe(1);
  expect(data.map(d=>d.values.actual)).toEqual([-4.25,-8.5,undefined]);
  expect(data.map(d=>d.values.target)).toEqual([-10,0,10]);
  expect(data.map(d=>d.position)).toEqual([0,.5,1]);
  expect(formatReading(chart,-8.5)).toBe('€-8.50');
  expect(formatReading(chart,NaN)).toBe('No reading');
 });
 it('treats authored labels as categories in one shared order, and spaces only full dates by date',()=>{
  const authored=(labels:string[]):ChartBlock=>({type:'chart',id:'bars',kind:'bar',placement:'supporting',series:[{name:'Average',points:labels.map(label=>({label,value:1}))}]});
  const categories=authored(['Type','Colour','Round 10']);
  expect(hasDateAxis(categories,chartData(categories,[],'all'))).toBe(false);
  const dated=authored(['2026-10-01','2026-10-02']);
  expect(hasDateAxis(dated,chartData(dated,[],'all'))).toBe(true);
  expect(hasDateAxis(chart,chartData(chart,[value('2026-10-01',1)],'all'))).toBe(true);
  const places=(...series:string[][])=>{
   const block:ChartBlock={type:'chart',id:'authored',kind:'line',placement:'primary',series:series.map((labels,at)=>({name:`S${at}`,points:labels.map(label=>({label,value:1}))}))};
   return chartData(block,[],'all').map(item=>[item.key,item.position]);
  };
  expect(places(['8','16','32'])).toEqual([['8',undefined],['16',undefined],['32',undefined]]);
  expect(places(['Week 1','Week 2'])).toEqual([['Week 1',undefined],['Week 2',undefined]]);
  expect(places(['2026-10-01','2026-10-05'],['2026-10-02'])).toEqual([['2026-10-01',0],['2026-10-02',.25],['2026-10-05',1]]);
  expect(places(['A','C'],['A','B','C','D']).map(([key])=>key)).toEqual(['A','B','C','D']);
  expect(places(['A','B'],['B','A','X']).map(([key])=>key)).toEqual(['A','B','X']);
 });
 it('selects the week by dates rather than number of observations and respects static ranges',()=>{
  const values=[value('2026-09-30',20),value('2026-10-01',1),value('2026-10-07',null)];
  expect(chartData(chart,values,'week').map(d=>d.key)).toEqual(['2026-10-01','2026-10-07']);
  const staticChart:ChartBlock={...chart,measure_id:undefined,ranges:[{id:'previous',label:'Previous',series:[{name:'Balance',points:[{label:'A',value:-1},{label:'B',value:null}]}]}]};
  expect(chartData(staticChart,[],'previous').map(d=>d.values.actual)).toEqual([-1,undefined]);
 });
});
it('edits a nested checklist by stable identity after reorder without replacing neighboring blocks',()=>{
 const blocks:Block[]=[{type:'section',id:'approach',title:'Approach',blocks:[{type:'text',id:'note',text:'Keep this'},{type:'checklist',id:'steps',items:[{id:'second',label:'Second',state:'open'},{id:'first',label:'First',state:'done'}]}]}];
 const updated=updatePageBlock(blocks,'steps',b=>b.type==='checklist'?{...b,items:b.items.map(i=>i.id==='second'?{...i,state:'done'}:i)}:b);
 expect(updated[0]).toEqual({...blocks[0],blocks:[{type:'text',id:'note',text:'Keep this'},{type:'checklist',id:'steps',items:[{id:'second',label:'Second',state:'done'},{id:'first',label:'First',state:'done'}]}]});
 expect((blocks[0] as Extract<Block,{type:'section'}>).blocks?.[1]).toMatchObject({items:[{state:'open'},{state:'done'}]});
});

it('inspection follows a corrected dated value and a corrected gap without a pointer move',()=>{
 const before=chartData(chart,[value('2026-10-01',4),value('2026-10-02',5)],'all');
 const key=before[0].key;
 expect(inspectedReading(before,key)?.values.actual).toBe(4);
 const corrected=chartData(chart,[value('2026-10-01',-2.5),value('2026-10-02',5)],'all');
 expect(inspectedReading(corrected,key)?.values.actual).toBe(-2.5);
 const missing=chartData(chart,[value('2026-10-01',null),value('2026-10-02',5)],'all');
 expect(inspectedReading(missing,key)?.values.actual).toBeUndefined();
});


it('preserves sum and composition semantics across ranges, gaps, and inspection',()=>{
 const aggregate:ChartBlock={...chart,measure_id:undefined,aggregate:'sum',target:3,series:[{name:'Teams',points:[{label:'A',value:2},{label:'B',value:null},{label:'C',value:4}]}]};
 const data=chartData(aggregate,[],'all');
 expect(chartHeadline(aggregate,data)).toMatchObject({value:6,target:9,missingCount:1});
 expect(chartHeadline(aggregate,data,'C')).toMatchObject({value:4,target:3});
 expect(chartHeadline(aggregate,data,'B').value).toBeUndefined();
 expect(chartHeadline(aggregate,chartData({...aggregate,series:[{name:'Teams',points:[{label:'A',value:null}]}]},[],'all')).value).toBeUndefined();
 const composition:ChartBlock={type:'chart',id:'plans',kind:'bar',placement:'primary',stacked:true,series:[{name:'Business',points:[{label:'Jul',value:600},{label:'Aug',value:800}]},{name:'Team',points:[{label:'Jul',value:1300},{label:'Aug',value:1500}]},{name:'Pro',points:[{label:'Jul',value:1600},{label:'Aug',value:1900}]}]};
 expect(chartHeadline(composition,chartData(composition,[],'all')).value).toBe(4200);
 expect(chartHeadline(composition,chartData(composition,[],'all'),'Jul').value).toBe(3500);
 const missing={...composition,series:[...composition.series!.slice(0,2),{name:'Pro',points:[{label:'Jul',value:1600}]}]};
 expect(chartHeadline(missing,chartData(missing,[],'all')).value).toBeUndefined();
 const emptyCategory={...composition,series:[...composition.series!,{name:'Unrecorded',points:[]}]};
 expect(chartHeadline(emptyCategory,chartData(emptyCategory,[],'all')).value).toBeUndefined();
 const ranged:ChartBlock={...aggregate,aggregate:undefined,target:10,ranges:[{id:'week',label:'Week',target:2,series:[{name:'Teams',points:[{label:'Mon',value:1}]}]},{id:'all',label:'All time',target:12,series:aggregate.series!}]};
 expect(chartHeadline(ranged,chartData(ranged,[],'week'))).toMatchObject({value:1,target:2});
 expect(chartHeadline(ranged,chartData(ranged,[],'all'))).toMatchObject({value:4,target:12});
});

it('reports approved threshold, progress, budget, and missing-reading states without inventing values',()=>{
 const floor:ChartBlock={...chart,format:{decimals:2},unit:'%',target_label:'floor',difference_unit:'pp'};
 expect(comparisonText(floor,99.72,99.5)).toBe('0.22 pp above floor');
 expect(comparisonText(floor,99.36,99.5)).toBe('0.14 pp below floor');
 expect(chartTone({...chart,below_target_tone:'attention'},4,5)).toBe('attention');
 expect(chartTone({...chart,reference:[{date:'2026-10-01',value:5}]},4,5)).toBe('bad');
 expect(comparisonText({...chart,kind:'progress'},12,12)).toBe('Target reached');
 expect(comparisonText({...chart,kind:'progress',format:undefined},14,12)).toBe('2 beyond target');
 expect(chartTone({...chart,kind:'time-budget',direction:undefined},3,8)).toBe('good');
 expect(chartTone({...chart,kind:'time-budget',direction:undefined},10,8)).toBe('bad');
 const gap=chartData(chart,[value('2026-10-01',4),value('2026-10-02',null)],'all');
 expect(missingReadingText(gap,'2026-10-02')).toBe('No reading for 2026-10-02');
 expect(missingReadingText(chartData(chart,[value('2026-10-02',null)],'all'))).toBe('No readings yet');
 const note=(readings:MeasureValue[],today:string,block:ChartBlock={...chart,kind:'number'})=>{const data=chartData(block,readings,'all');return figureNote(block,data,chartHeadline(block,data),today);};
 expect(note([value('2026-10-02',4)],'2026-10-02')).toBeUndefined();
 expect(note([value('2026-10-02',4)],'2026-10-05')).toBe(chartData(chart,[value('2026-10-02',4)],'all')[0]!.label);
 expect(note([],'2026-10-05')).toBe('no readings yet');
 expect(note([value('2026-10-01',4),value('2026-10-02',null)],'2026-10-02',{...chart,kind:'number',aggregate:'sum'})).toBe('some readings missing');
 expect(chartHeadline({...chart,kind:'time-budget'},chartData(chart,[value('2026-10-02',-1)],'all')).value).toBeUndefined();
});

import type {ScalarChartProjection,ScalarChartPoint} from '../src/lib/pageKit/contracts';
const formula:ChartBlock={...chart,expectation:{op:'constant',value:5},reference:[{date:'2026-10-29',value:999}]};
const point=(date:string,actual:number|null,expected:number|null,break_before=false):ScalarChartPoint=>({
 date,actual:value(date,actual),expected:{status:expected===null?'missing_input':'value',value:expected,inputs:[],missing_inputs:[],coverage_status:'not_applicable',coverage_reasons:[]},
 difference:actual===null||expected===null?null:actual-expected,meets_expectation:actual===null||expected===null?null:actual>=expected,break_before,
});
const projected=(points:ScalarChartPoint[],summary_date:string|null='2026-10-29'):ScalarChartProjection=>({kind:'scalar',expected_source:'expectation',today:'2026-10-29',first_date:points[0].date,last_date:points.at(-1)!.date,summary_date,points});

it('uses measure-local today for formula windows and keeps future targets out of the default headline',()=>{
 const projection=projected(Array.from({length:43},(_,index)=>{
  const date=new Date(Date.UTC(2026,8,20+index)).toISOString().slice(0,10);
  return point(date,date==='2026-10-29'||date>'2026-10-29'?null:4,5,date==='2026-10-28');
 }));
 const week=chartData(formula,[],'week',projection),month=chartData(formula,[],'month',projection),all=chartData(formula,[],'all',projection);
 expect(week.map(item=>item.key)).toEqual(['2026-10-23','2026-10-24','2026-10-25','2026-10-26','2026-10-27','2026-10-28','2026-10-29']);
 expect(month).toHaveLength(30);
 expect(all.at(-1)?.key).toBe('2026-11-01');
 expect(all.find(item=>item.key==='2026-10-28')?.breakBefore).toEqual({target:true});
 const current=chartHeadline(formula,all,null,projection);
 expect(current).toMatchObject({value:undefined,target:5,label:'Oct 29'});
 expect(chartTone(formula,current.value,current.target,current.point)).toBe('neutral');
 const inspected=chartHeadline(formula,all,'2026-10-28',projection);
 expect(inspected).toMatchObject({value:4,target:5,label:'Oct 28',point:{difference:-1,meets_expectation:false}});
 expect(comparisonText(formula,inspected.value,inspected.target,inspected.point)).toBe('€1.00 below target');
 expect(chartTone(formula,100,0,inspected.point)).toBe('bad');
 const precise=point('2026-10-28',4.99999,5);
 expect(comparisonText(formula,precise.actual.value!,precise.expected.value!,precise)).toBe('€0.00 below target');
 expect(chartTone(formula,precise.actual.value!,precise.expected.value!,precise)).toBe('bad');
 const corrected=projected(projection.points.map(item=>item.date==='2026-10-28'?point(item.date,6,5):item));
 expect(chartHeadline(formula,chartData(formula,[],'all',corrected),'2026-10-28',corrected)).toMatchObject({value:6,point:{difference:1,meets_expectation:true}});
});

it('never substitutes legacy targets for pending, invalid, or future-only formula projections',()=>{
 expect(chartData(formula,[value('2026-10-29',10)],'all')).toEqual([]);
 expect(chartHeadline(formula,[])).toMatchObject({value:undefined,target:undefined});
 expect(chartTone(formula,10,0)).toBe('neutral');
 expect(comparisonText(formula,10,0)).toBe('');
 const failed=projected([point('2026-10-29',10,null)]);
 const data=chartData(formula,[],'all',failed);
 expect(data[0].values).toEqual({actual:10,target:undefined});
 expect(data[0].comparisons).toEqual({actual:null});
 expect(chartTone(formula,10,0,failed.points[0])).toBe('neutral');
 const future=projected([point('2026-10-30',null,20)],null);
 expect(chartHeadline(formula,chartData(formula,[],'all',future),null,future)).toMatchObject({value:undefined,target:undefined,label:undefined});
 expect(chartHeadline(formula,chartData(formula,[],'all',future),'2026-10-30',future)).toMatchObject({value:undefined,target:20,label:'Oct 30'});
});

import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ChartView} from '../src/lib/charts/ChartView';
import {Gauge} from '../src/lib/charts/components/gauge';
import {gaugeArc,gaugePoint} from '../src/lib/charts/lib/gauge-geometry';

it('preserves the dial endpoints, bounded sweep, and target coordinates across both path precisions',()=>{
 const empty='M 20.302 79.698 A 42 42 0 0 1 20.302 79.698';
 const full='M 20.302 79.698 A 42 42 0 1 1 79.698 79.698';
 expect(gaugeArc(-1,3)).toBe(empty);
 expect(gaugeArc(0,3)).toBe(empty);
 expect(gaugeArc(.5,3)).toBe('M 20.302 79.698 A 42 42 0 0 1 50.000 8.000');
 expect(gaugeArc(1,3)).toBe(full);
 expect(gaugeArc(2,3)).toBe(full);
 expect(gaugeArc(1)).toContain('20.301515190165');
 expect(gaugeArc(1)).not.toBe(full);
 expect(gaugePoint(.5,35)).toEqual({x:50,y:15});
 expect(gaugePoint(.5,49)).toEqual({x:50,y:1});
});

it('retains read-only meter bounds, target marker and formatted inspection rows',()=>{
 const render=(reading:number,target=50)=>renderToStaticMarkup(createElement(Gauge,{
  label:'Distance',value:reading,min:0,max:100,unit:' m',formatValue:number=>`${number} m`,
  target:{value:target,label:`${target} m target`},
 }));
 const markup=render(150);
 const meter=markup.match(/<svg[^>]*role="meter"[^>]*>/)?.[0];
 expect(meter).toContain('aria-label="Distance"');
 expect(meter).toContain('aria-valuemin="0"');
 expect(meter).toContain('aria-valuemax="100"');
 expect(meter).toContain('aria-valuenow="100"');
 expect(meter).toContain('aria-valuetext="150 m, 50 m target"');
 expect(meter).toContain('focusable="false"');
 expect(markup).toContain('data-gauge-target="50"');
 expect(markup.match(/d="M 50 15 L 50 1"/g)).toHaveLength(2);
 expect(markup).toMatch(/<div[^>]*class="[^"]*readout[^"]*"[^>]*aria-hidden="true"/);
 expect(markup).toMatch(/data-tooltip-series="actual"[\s\S]*?>Current<[^]*?>150 m</);
 expect(markup).toMatch(/data-tooltip-series="target"[^]*?data-dashed="true"[^]*?>Target<[^]*?>50 m</);
 expect(render(-5)).toContain('aria-valuenow="0"');
 expect(render(25,120)).not.toContain('data-gauge-target=');
});

it('compares retained scalar values through reference paths, sums and corrected inspection regardless of coverage',()=>{
 const partial:MeasureValue={...value('2026-10-28',0),coverage_status:'partial',coverage_reasons:['The query covers part of the date.'],query_start_at:Date.parse('2026-10-28T06:11:26Z')/1000,query_end_at:Date.parse('2026-10-29T00:00:00Z')/1000};
 const unknown:MeasureValue={...value('2026-10-29',8),coverage_status:'unknown',coverage_reasons:['No query bounds are supplied.']};
 const complete:MeasureValue={...value('2026-10-27',6),coverage_status:'complete'};
 const target:ChartBlock={...chart,target:5,reference:[{date:'2026-10-27',value:5},{date:'2026-10-29',value:5}]};
 const data=chartData(target,[complete,partial,unknown],'week');
 expect(data.map(item=>item.values.actual)).toEqual([6,0,8]);
 expect(data.map(item=>item.values.target)).toEqual([5,5,5]);
 expect(data.map(item=>item.comparisons?.actual)).toEqual([true,false,true]);
 const selected=chartHeadline(target,data,'2026-10-28');
 expect(selected).toMatchObject({value:0,target:5,coverage_status:'partial'});
 for(const direction of ['atleast','atmost'] as const){
  expect(chartTone({...target,direction},selected.value,selected.target)).toBe(direction==='atmost'?'good':'bad');
 }
 expect(comparisonText(target,0,5)).toBe('€5.00 below target');
 const total=chartHeadline({...target,aggregate:'sum'},data);
 expect(total).toMatchObject({value:14,target:15,coverage_status:'partial'});
 const missing=chartHeadline({...target,aggregate:'sum'},chartData(target,[complete,{...value('2026-10-28',null),coverage_status:'complete'}],'all'));
 expect(missing).toMatchObject({value:6,target:10,coverage_status:'unknown'});
 const corrected=chartData(target,[complete,{...partial,coverage_status:'complete'},unknown],'all');
 expect(chartHeadline(target,corrected,'2026-10-28').coverage_status).toBe('complete');
 expect(comparisonText(target,8,5)).toBe('€3.00 above target');
 expect(chartTone(target,8,5)).toBe('good');
});

it('preserves formula verdicts with unknown actual or expected source coverage',()=>{
 const sample=point('2026-10-29',8,5);
 sample.expected={...sample.expected,coverage_status:'unknown',coverage_reasons:['The comparison period lacks coverage.']};
 const projection=projected([sample]);
 const data=chartData(formula,[],'all',projection),current=chartHeadline(formula,data,null,projection);
 expect(data[0].comparisons).toEqual({actual:true});
 expect(current.coverage_status).toBe('unknown');
 expect(chartTone(formula,8,5,current.point)).toBe('good');
 expect(comparisonText(formula,8,5,current.point)).toBe('€3.00 above target');
});

it('compares partial readings across number, progress, budget and gauge',()=>{
 const partial:MeasureValue={...value('2026-10-29',8),coverage_status:'partial',coverage_reasons:['Only part of this date was queried.'],query_start_at:Date.parse('2026-10-29T06:00:00Z')/1000,query_end_at:Date.parse('2026-10-29T21:04:10Z')/1000};
 for(const kind of ['number','progress','time-budget','gauge'] as const){
  const markup=renderToStaticMarkup(createElement(ChartView,{block:{...chart,kind,target:5},values:[partial],narrow:false,preferenceKey:`scalar-${kind}`}));
  expect(markup).not.toContain('Partial reading');
  expect(markup).not.toContain('Partial difference:');
  expect(markup).not.toContain('Observation details');
  if(kind==='number'||kind==='progress')expect(markup).toContain('var(--accent-done)');
  if(kind==='gauge')expect(markup).toContain('On target');
  if(kind==='time-budget')expect(markup).toContain('Over budget');
 }
 const supporting=renderToStaticMarkup(createElement(ChartView,{block:{...chart,kind:'number',placement:'supporting',target:5},values:[{...partial,coverage_status:'unknown'}],narrow:true,preferenceKey:'unknown-support'}));
 expect(supporting).not.toContain('Coverage unavailable');
 expect(supporting).toContain('€3.00 above target');
 expect(supporting).not.toContain('Observation details');
});


it('separates word units while preserving authored suffixes and numeric formatting',()=>{
 const units:ChartBlock={...chart,format:{decimals:2},unit:'exception events'};
 expect(formatReading(units,1234.5)).toBe('1,234.50 exception events');
 expect(formatTrimmedReading(units,1234)).toBe('1,234 exception events');
 expect(formatTrimmedReading(units,-1.25)).toBe('-1.25 exception events');
 expect(readingSuffix({...units,unit:'小时'})).toBe(' 小时');
 expect(readingSuffix({...units,unit:'\t hours'})).toBe('\t hours');
 expect(readingSuffix({...units,unit:' hours'})).toBe(' hours');
 expect(formatReading({...units,unit:'%'},2)).toBe('2.00%');
 expect(readingSuffix({...units,unit:''})).toBe('');
 expect(readingSuffix({...units,unit:undefined})).toBe('');
 for(const suffix of ['', 'h', 'k']) {
  const literal={...units,format:{decimals:1,suffix}};
  expect(formatReading(literal,2)).toBe(`2.0${suffix}`);
  expect(formatTrimmedReading(literal,2)).toBe(`2${suffix}`);
 }
 expect([1000,600000,1500000,-2500].map(value=>formatAxisTick(units,value))).toEqual(['1k','600k','1.5M','-2.5k']);
 expect(formatAxisTick({...units,format:{prefix:'€',decimals:2}},2500)).toBe('€2.5k exception events');
 expect(formatAxisTick({...units,format:{prefix:'€',suffix:''}},2500)).toBe('€2.5k');
 expect(formatReading({...units,format:{prefix:'€',decimals:2}},-2.5)).toBe('€-2.50 exception events');
});


it('uses the supplied server date for deadline-only tones and gives saved completion precedence',()=>{
 const today='2026-10-30';
 expect(deadlineTone('2026-10-29',false,today)).toBe('bad');
 expect(deadlineTone('2026-10-30',false,today)).toBe('attention');
 expect(deadlineTone('2026-10-31',false,today)).toBe('neutral');
 expect(deadlineTone(null,false,today)).toBe('neutral');
 expect(deadlineTone(undefined,true,today)).toBe('neutral');
 expect(deadlineTone('2026-10-29',true,today)).toBe('good');
 expect(deadlineTone('2026-10-31',true,today)).toBe('good');
 expect(deadlineTone('2026-10-29',true,undefined)).toBe('neutral');
 expect(deadlineTone('2026-10-30',false,'2026-10-31')).toBe('bad');
 expect(['bad','attention','good','neutral'].map(tone=>deadlineColor(tone as HeadlineStatus))).toEqual([
  'var(--accent-error)','var(--accent-attention)','var(--accent-done)','inherit',
 ]);
});

import {headlineFor,headlineTag} from '../src/lib/pageKit/headlines';
import type {HeadlineStatus,HolderHeadline} from '../src/lib/pageKit/contracts';
// Risk: the sidebar tag, tint and hover each read a holder's headline. A neutral status must show
// no tag and no tint.
it('gives the sidebar tag and tint from a holder headline, and none for a neutral one',()=>{
 const headline=(holder_kind:'chief'|'manager',holder_id:string|null,status:HeadlineStatus):HolderHeadline=>({holder_kind,holder_id,status,
  block:{type:'checklist',id:'steps',items:[]},deadline:null,completed:false,page_revision:1});
 const headlines=[headline('chief',null,'bad'),headline('manager','si_a','attention'),headline('manager','si_b','neutral')];
 expect(headlineFor(headlines,{kind:'chief',id:'chief'})).toBe(headlines[0]);
 expect(headlineFor(headlines,{kind:'manager',id:'si_a'})).toBe(headlines[1]);
 expect(headlineFor(headlines,{kind:'manager',id:'si_c'})).toBeNull();
 expect(headlineTag(headlines[0])).toEqual({status:'bad',label:'Off track'});
 expect(headlineTag(headlines[1])).toEqual({status:'attention',label:'At risk'});
 expect(headlineTag({...headlines[1],status:'good'})).toEqual({status:'good',label:'On track'});
 expect(headlineTag(headlineFor(headlines,{kind:'manager',id:'si_b'}))).toBeNull();
 expect(headlineTag(null)).toBeNull();
});

it('keeps the whole card for a chart with no readings or only zeros, and draws a stacked chart without a legend',()=>{
 const authored=(values:(number|null)[][]):ChartBlock=>({type:'chart',id:'parts',kind:'bar',placement:'primary',stacked:true,series:values.map((points,index)=>({name:`Project ${index}`,points:points.map((reading,at)=>({label:`P${at}`,value:reading}))}))});
 const draw=(block:ChartBlock,props:{loading?:boolean}={})=>renderToStaticMarkup(createElement(ChartView,{block,values:[],narrow:false,preferenceKey:`quiet-${block.kind}`,...props}));
 const linked=draw({...chart,title:'[Distance](/files/title)',caption:'[Route](/files/route.html)'});
 expect(linked).toContain('<h2>Distance</h2>');
 expect(linked).toContain('href="/files/route.html"');
 const cases:[ChartBlock,RegExp,boolean][]=[[authored([[0,0],[0,0]]),/<canvas/,false],[{...authored([[0,null]]),kind:'line',stacked:false},/<svg/,false],[{...authored([[null,null]]),kind:'line',stacked:false},/<svg/,true],[{...chart,measure_id:undefined,series:[]},/<svg/,true],[authored([[null,null]]),/<svg/,true]];
 for(const [block,plot,empty] of cases){
  const markup=draw(block);
  expect(markup).toMatch(plot);
  expect(markup).toContain('class="headline"');
  expect(markup.includes('No data yet')).toBe(empty);
  expect(markup).not.toContain('0 in this range');
 }
 const ends=(range:string)=>frameDays(chart,[],undefined,range,'2026-12-11').map(day=>[day.axisLabel,day.position]);
 expect(ends('month')).toEqual([['Nov 12',0],['Dec 11',1]]);
 expect(ends('week')).toEqual([['Dec 5',0],['Dec 11',1]]);
 expect(ends('all')).toEqual([['Dec 11',1]]);
 const waiting=draw({...chart,title:'First opens'},{loading:true});
 expect(waiting).toMatch(/First opens[\s\S]*class="headline"[\s\S]*<svg/);
 expect(waiting).toContain('data-current="loading"');
 expect(waiting).not.toMatch(/No data yet|missing-value/);
 const small=(loading:boolean)=>renderToStaticMarkup(createElement(ChartView,{block:{...chart,placement:'supporting'},values:[],narrow:true,preferenceKey:'small',loading}));
 expect(small(false)).toContain('Current reading unavailable');
 expect(small(true)).not.toMatch(/Current reading unavailable|missing-value/);
 const filled=draw(authored([[3,0],[1,2]]));
 expect(filled).not.toMatch(/No data yet/);
 expect(filled).not.toContain('Chart legend');
 expect(filled).toContain('<canvas');
});

it('draws named things as rows, with written order, a short list and target verdicts',()=>{
 const named=(count:number,extra:Partial<ChartBlock>={}):ChartBlock=>({type:'chart',id:'named',kind:'bar',placement:'primary',series:[{name:'Count',points:Array.from({length:count},(_,at)=>({label:`Item ${at}`,value:at}))}],...extra});
 const draw=(block:ChartBlock)=>renderToStaticMarkup(createElement(ChartView,{block,values:[],narrow:false,preferenceKey:'named'}));
 const names=(markup:string)=>[...markup.matchAll(/bar-row-name" title="([^"]+)"/g)].map(match=>match[1]);
 expect(names(draw(named(9)))).toHaveLength(9);
 const long=draw(named(12));
 expect(names(long)).toEqual(Array.from({length:8},(_,at)=>`Item ${at}`));
 expect(long).toContain('Show all 12');
 expect([...draw(named(3,{target:1})).matchAll(/data-verdict="(\w+)"/g)].map(match=>match[1])).toEqual(['missed','met','met']);
 expect(draw(named(3,{series:[{name:'Net',points:[{label:'A',value:-1}]}]}))).toContain('<canvas');
});

it('groups days that do not fit into weeks with a sum or an average day',()=>{
 const values=(readings:Record<string,number>)=>Object.entries(readings).map(([date,value])=>({measure_id:'m',date,value,status:'value'})) as unknown as MeasureValue[];
 const days=values({'2026-12-06':1,'2026-12-07':2,'2026-12-08':4});
 const weeks=(block:ChartBlock)=>{const found=chartWeeks(block,chartData(block,days,'all'),'all')!;return found.data.map(week=>[week.label,week.values.actual,week.values.target]);};
 const daily:ChartBlock={type:'chart',id:'daily',kind:'bar',placement:'primary',measure_id:'m',target:2};
 expect(weeks({...daily,aggregate:'sum'})).toEqual([['Week of Nov 30',1,2],['Week of Dec 7',6,4]]);
 expect(weeks(daily)).toEqual([['Week of Nov 30',1,2],['Week of Dec 7',3,2]]);
 expect(chartWeeks({...daily,format:{decimals:0}},chartData(daily,values({'2026-12-07':0,'2026-12-08':1,'2026-12-09':0}),'all'),'all')).toMatchObject({block:{format:{decimals:1}},data:[{values:{actual:.3}}]});
 const weekly=chartData(daily,values({'2026-12-07':2,'2026-12-14':4}),'all');
 expect(chartWeeks(daily,weekly,'all')).toBeUndefined();
});

it('averages a stacked snapshot by week, so its total stays the size of a day',()=>{
 const day=(at:number)=>`2026-12-${String(7+at).padStart(2,'0')}`;
 const open=(name:string,readings:(number|null)[])=>({name,points:readings.map((reading,at)=>({label:day(at),value:reading}))});
 const snapshot=(series:ChartBlock['series'],extra:Partial<ChartBlock>={}):ChartBlock=>({type:'chart',id:'open',kind:'bar',placement:'primary',stacked:true,series,...extra});
 const week=(block:ChartBlock)=>chartWeeks(block,chartData(block,[],'all'),'all')!.data[0].values;
 const steady=[open('A',Array(7).fill(30)),open('B',Array(7).fill(12))];
 expect(week(snapshot(steady))).toEqual({actual:30,B:12});
 expect(week(snapshot(steady,{aggregate:'sum'}))).toEqual({actual:210,B:84});
 expect(week(snapshot([open('A',[30,30,null]),open('B',[null,10,null])]))).toEqual({actual:30,B:5});
});

it('groups a live stacked chart saved as Daily when its weekly readings arrive, and never named things',()=>{
 const read=(quantity:number)=>({status:'value',value:quantity,numerator:null,denominator:null,partial:false,missing_dates:[],reasons:[]});
 const range=(id:string,dates:(string|null)[])=>({id,label:id,first_date:'2026-12-06',last_date:'2026-12-09',axis:dates[0]===null?'category':'date',summary:{actual:read(1)},point_summaries:[],series:[{key:'a',label:'A',summary:read(1),points:dates.map((date,at)=>({key:date??`k${at}`,label:date??`Name ${at}`,date,actual:read(at+1)}))}]});
 const part=(...ranges:ReturnType<typeof range>[])=>({values:[],sources:[],charts:{live:{kind:'category',today:'2026-12-09',timezone:'UTC',range_choices:['daily','weekly','monthly'],ranges,dataset_results:[],measure_values:[]}}}) as unknown as ChartPart;
 const live:ChartBlock={type:'chart',id:'live',kind:'bar',placement:'primary',stacked:true,binding:{} as never};
 const weeks=(id:string,...parts:ChartPart[])=>{const projection=mergeParts(parts,()=>undefined)!.charts.live;return chartWeeks(live,chartData(live,[],id,projection),id,projection)?.data.map(item=>[item.label,item.values.a]);};
 const daily=part(range('daily',['2026-12-06','2026-12-07','2026-12-08','2026-12-09'])),rest=part(range('weekly',['2026-11-23','2026-11-30','2026-12-07']));
 expect(weeks('daily',daily)).toBeUndefined();
 expect(weeks('daily',daily,rest)).toEqual([['Week of Nov 30',2],['Week of Dec 7',3]]);
 expect(weeks('month',part(range('month',[null,null,null])),rest)).toBeUndefined();
});

it('puts the top guide line at a tight round number',()=>{
 expect([0,.3,1,7,43,120,1300].map(roundTop)).toEqual([1,expect.closeTo(.3),1,8,50,120,1500]);
});

it('gives whole-number axes to whole readings, fits small ones, and says what a measure headline is',()=>{
 const days=(...readings:(number|undefined)[])=>readings.map((reading,at)=>({key:`2026-12-0${at+1}`,label:`2026-12-0${at+1}`,values:{actual:reading,target:.5}}));
 expect(hasWholeAxis(chart,days(0,1,2,undefined))).toBe(true);
 expect(hasWholeAxis(chart,days(0,1.5))).toBe(false);
 expect(hasWholeAxis(chart,days(undefined))).toBe(false);
 expect(measureHeadlineLabel(chart,{value:0,label:'Dec 11',day:'2026-12-11'},'2026-12-11')).toBe('Today so far');
 expect(measureHeadlineLabel(chart,{value:3,label:'Dec 10',day:'2026-12-10'},'2026-12-11')).toBe('Dec 10');
 expect(measureHeadlineLabel({...chart,aggregate:'sum'},{value:9,label:undefined},'2026-12-11')).toBe('Total');
 expect(measureHeadlineLabel(chart,{value:undefined,label:'Dec 10',day:'2026-12-10'},'2026-12-11')).toBeUndefined();
 expect(measureHeadlineLabel({...chart,measure_id:undefined},{value:3,label:'R2',day:'R2'},'2026-12-11')).toBeUndefined();
 const markup=renderToStaticMarkup(createElement(ChartView,{block:{...chart,target:undefined,format:undefined},values:[value('2026-12-10',2),value('2026-12-11',0)],narrow:false,preferenceKey:'today',today:'2026-12-11'}));
 expect(markup).toMatch(/class="comparison"[^>]*><span>Today so far<\/span>/);
 const rates=(readings:number[],extra:Partial<ChartBlock>={})=>{
  const block:ChartBlock={type:'chart',id:'rates',kind:'line',placement:'primary',series:[{name:'Rate',points:readings.map((reading,at)=>({label:`R${at}`,value:reading}))}],...extra};
  return renderToStaticMarkup(createElement(ChartView,{block,values:[],narrow:false,preferenceKey:'rates'}));
 };
 for(const [format,first,last] of [[undefined,'0.2','0.4'],[{decimals:2},'0.20','0.40'],[{decimals:0},'0','0']] as const){
  const html=rates([.2,.4],{format});
  expect(html.match(/data-current="0.4"><span[^>]*><span[^>]*>([^<]+)/)?.[1]).toBe(last);
  expect([...html.matchAll(/<td>(.*?)<\/td>/g)].map(cell=>cell[1])).toEqual([first,last]);
 }
 const reference=[{date:'2026-12-01',value:40},{date:'2026-12-04',value:45}];
 for(const [reading,expected] of [[41,'42'],[41.2,'41.7']] as const){
  const html=renderToStaticMarkup(createElement(ChartView,{block:{...chart,format:undefined,reference},values:[value('2026-12-02',reading)],narrow:false,preferenceKey:'reference'}));
  expect([...html.matchAll(/<td>(.*?)<\/td>/g)].map(cell=>cell[1])).toEqual([String(reading),expected]);
 }
 const top=(readings:number[],extra:Partial<ChartBlock>={})=>{
  const markup=rates(readings,extra);
  return [...markup.matchAll(/<b>(.*?)<\/b>/g)].at(-1)?.[1];
 };
 expect(top([.02,.04])).toBe('0.04');
 expect(top([0,0])).toBe('1');
 expect(top([0,0],{target:.5})).toBe('1');
});

it('gives a legend line chart one hue per line and restores the lines this tab turned off',()=>{
 const lines:ChartBlock={type:'chart',id:'council',kind:'line',placement:'primary',legend:true,series:[
  {name:'Overall',points:[{label:'R1',value:7},{label:'R2',value:8}]},
  {key:'opus',name:'Overall Opus',dashed:true,points:[{label:'R1',value:6},{label:'R2',value:8}]},
  {key:'gpt',name:'Overall GPT',color:'teal',points:[{label:'R1',value:8},{label:'R2',value:9}]}]};
 vi.stubGlobal('sessionStorage',{getItem:(key:string)=>key==='council'?JSON.stringify({range:'all',hidden:['opus']}):null,setItem:()=>{}});
 const draw=(compact=false)=>renderToStaticMarkup(createElement(ChartView,{block:lines,values:[],narrow:false,preferenceKey:'council',compact}));
 const markup=draw();
 const entries=[...markup.matchAll(/<button type="button" aria-pressed="(true|false)">.*?--series:([^"]+?)".*?<\/span>([^<]+)<\/button>/g)].map(([,on,color,label])=>[label,on,color]);
 expect(entries).toEqual([['Overall','true','var(--chart-series-blue)'],['Overall Opus','false','var(--chart-series-orange)'],['Overall GPT','true','var(--chart-series-teal)']]);
 expect(markup).toMatch(/data-dashed="true"[^>]*--series:var\(--chart-series-orange\)/);
 expect(draw(true)).not.toContain('aria-pressed');
});
