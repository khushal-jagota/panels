import {versionedJsonQuery} from '../queryCatalogue';
import type {HeadlineStatus,HeadlinesResponse,HolderHeadline} from './contracts';

export const headlinesQuery=()=>versionedJsonQuery<HeadlinesResponse>(['headlines'],'/api/headlines');

export function headlineFor(headlines:readonly HolderHeadline[]|undefined,holder:{kind:'chief'|'manager';id:string}):HolderHeadline|null{
 return headlines?.find(headline=>headline.holder_kind===holder.kind&&(holder.kind==='chief'||headline.holder_id===holder.id))??null;
}

export function headlineTag(headline:HolderHeadline|null|undefined):{status:Exclude<HeadlineStatus,'neutral'>;label:string}|null{
 if(!headline||headline.status==='neutral')return null;
 const status=headline.status;
 return {status,label:status==='bad'?'Off track':status==='attention'?'At risk':'On track'};
}
