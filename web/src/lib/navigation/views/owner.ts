import { utf8ByteLength } from "../../encoding";
import { VIEW_PROJECTION_VERSION } from "../contracts";
import type {ViewRequest,ViewSnapshot,ViewFrame,ViewWindowRequest,ViewOwner,CurrentAuthority} from '../contracts';
import type {NavigationPublication} from '../publication';
import type {NavigationHealth,ScopedNavigationOwnerState} from '../owner';
import {createNavigationKnowledge,type DurableFact} from '../knowledge';
import {compareRevision,sameAuthority} from '../identity';
import {applyFrame,sameDomain} from './applyFrame';
import {createViewTransport,type ViewConnection,type ViewTransport} from './transport';
import {NavigationRequestError} from '../transport';
import {LIVE_FEED_RETRY_MS} from '../../liveSocket';

const SCOPE_RESPONSE_TIMEOUT_MS=15_000;
const VIEW_ROW_BUDGET=256;
/** The request of a page that can open next. */
export const PAGE_AHEAD_DEMAND='page-ahead';

function allocateRows(windows:ViewWindowRequest[],budget:number):number {
  const desired=windows.map(window=>window.limit);
  for(const window of windows)window.limit=0;
  let remaining=budget;
  for(let position=0;remaining>0&&position<60;position++) {
    let allocated=false;
    for(const [index,window] of windows.entries()) {
      if(remaining>0&&position<desired[index]) {
        window.limit++;
        remaining--;
        allocated=true;
      }
    }
    if(!allocated)break;
  }
  return budget-remaining;
}

export type ViewDemand={selected?:ViewOwner|null;selected_conversation_id?:string|null;windows:readonly ViewWindowRequest[]};
export function viewWindow(section:ViewWindowRequest['section'],owner:ViewOwner|null=null,options:Partial<Omit<ViewWindowRequest,'section'|'owner'>>={}):ViewWindowRequest {
  return {section,owner,group:'all',child_filter:'all',anchor:null,direction:'after',limit:30,...options};
}
export function windowIdentity(window:ViewWindowRequest):string {
  return JSON.stringify([window.section,window.owner?.kind,window.owner?.id,window.group,window.child_filter]);
}
export function defaultViewRequest(locale='en-US'):ViewRequest {
  return {projection_version:VIEW_PROJECTION_VERSION,scope_generation:0,locale,selected:null,selected_conversation_id:null,windows:[
    viewWindow('rail_parents',null,{limit:60}),
    viewWindow('active_tickets',null,{limit:0}),
    viewWindow('unread',null,{limit:20}),
  ]};
}

export function createScopedNavigationOwner(options:{transport?:ViewTransport;request?:ViewRequest;reconnectDelayMs?:number;saved?:NavigationPublication}={}) {
  const transport=options.transport ?? createViewTransport();
  const knowledge=createNavigationKnowledge();
  const listeners=new Set<(state:ScopedNavigationOwnerState)=>void>();
  const demands=new Map<string,ViewDemand>();
  let request=options.request ?? defaultViewRequest(typeof navigator==='undefined'?'en-US':navigator.language.startsWith('de')?'de-DE':'en-US');
  let activeRequest=request;
  let pendingScope:{controller:AbortController;close:()=>void}|undefined;
  let scopeToken=0;
  let state:ScopedNavigationOwnerState={connection:'idle',generation:0,error:null,health:null,publication:undefined,effective:undefined};
  let current:ViewSnapshot|undefined;
  let publicationSequence=0;
  let started=false,disposed=false;
  let controller=new AbortController();
  let closeStream:ViewConnection|undefined;
  let sentScopes:{scope:ViewRequest;resolve:()=>void;reject:(error:Error)=>void}[]=[];
  let reconnect:ReturnType<typeof setTimeout>|undefined;
  let demandScheduled=false;
  let scopeOperation:{scope:number;promise:Promise<void>}|undefined;
  let priorityWindow:string|undefined;
  const retiredSessions=new Set<string>();
  let lastAuthority:CurrentAuthority|undefined;
  // The saved view is for display only. It never becomes `current`, so no admission rule compares against it.
  if(options.saved){knowledge.accept(options.saved);state={...state,publication:options.saved,effective:knowledge.loseRuntime()};}
  function emit(){for(const listener of listeners)listener(state);}
  function publication(value:ViewSnapshot,sequence=++publicationSequence):NavigationPublication {
    return Object.freeze({publicationId:sequence,admissionToken:`view:${state.generation}:${sequence}`,continuity:value.coverage,cursor:null,mode:value.mode,authority:value.authority,records:Object.freeze(value.content.records),view:Object.freeze({id:value.view_id,scopeGeneration:value.scope_generation,contentVersion:value.content_version,orderingGeneration:value.ordering_generation,windows:Object.freeze(value.content.windows),counts:Object.freeze(value.content.counts),workingTickets:Object.freeze(value.content.working_tickets)})});
  }
  function rememberAuthority(authority:CurrentAuthority) {
    if(lastAuthority && lastAuthority.delivery_session_id!==authority.delivery_session_id) {
      if(retiredSessions.size>=64)throw new Error('Navigation authority history full; reload workspace');
      retiredSessions.add(lastAuthority.delivery_session_id);
    }
    lastAuthority=authority;
  }
  function admit(value:ViewFrame,generation:number,scope=activeRequest):NavigationPublication|undefined {
    if(disposed || generation!==state.generation) return;
    if(value.scope_generation!==scope.scope_generation)throw new Error('Obsolete navigation view scope');
    if(value.event==='reset')throw new Error('Navigation view reset');
    if(retiredSessions.has(value.authority.delivery_session_id))throw new Error('Retired navigation authority');
    if(lastAuthority?.delivery_session_id===value.authority.delivery_session_id && compareRevision(value.authority.availability.generation,lastAuthority.availability.generation)<0)throw new Error('Obsolete navigation authority');
    if(value.event==='snapshot' && current && sameDomain(value.coverage,current.coverage) && compareRevision(value.coverage.revision,current.coverage.revision)<0)throw new Error('Obsolete navigation coverage');
    const next=applyFrame(current,value);
    const unchanged=current && next.view_id===current.view_id && next.content_version===current.content_version && sameAuthority(next.authority,current.authority) && state.effective?.runtimeCurrent===true;
    rememberAuthority(next.authority);
    current=next;
    const admitted=publication(next);
    // Recovery concerns the demanded scope. Updates to the retained active scope
    // cannot clear the warning for its failed replacement.
    const health:NavigationHealth=(value.event==='snapshot'||value.event==='rescope') && scope.scope_generation===request.scope_generation ? null : state.health;
    const healthChanged=health!==state.health;
    if(value.event==='checkpoint' || unchanged) {
      state={...state,publication:admitted,health};
      if(healthChanged)emit();
      return admitted;
    }
    state={...state,publication:admitted,effective:knowledge.accept(admitted),connection:'subscribed',error:null,health};
    emit();
    return admitted;
  }
  function admitActive(frame:ViewFrame,generation:number):NavigationPublication|undefined {
    if(frame.event!=='rescope' || disposed || generation!==state.generation)return admit(frame,generation,activeRequest);
    const index=sentScopes.findIndex(entry=>entry.scope.scope_generation===frame.scope_generation);
    if(index<0)throw new Error('Unrequested navigation rescope');
    const answered=sentScopes.splice(0,index+1);
    activeRequest=answered[answered.length-1].scope;
    const result=admit(frame,generation,activeRequest);
    if(scopeOperation?.scope===activeRequest.scope_generation)scopeOperation=undefined;
    for(const entry of answered)entry.resolve();
    return result;
  }
  function dropSentScopes(){const dropped=sentScopes;sentScopes=[];for(const entry of dropped)entry.reject(new Error('Obsolete navigation scope'));}
  function cancelPending(){scopeToken++;pendingScope?.controller.abort();pendingScope?.close();pendingScope=undefined;}
  function lose(connection:ScopedNavigationOwnerState['connection'],preserveOperation=false) {
    if(!preserveOperation)scopeOperation=undefined;
    cancelPending();dropSentScopes();controller.abort();closeStream?.();closeStream=undefined;clearTimeout(reconnect);
    controller=new AbortController();
    const generation=state.generation+1;

    state={...state,generation,connection,effective:knowledge.loseRuntime()};emit();
    return generation;
  }
  function failure(generation:number,error=new NavigationRequestError('Navigation unavailable','unavailable'),health:NavigationHealth={state:'reconnecting'}) {
    if(disposed||generation!==state.generation)return;
    state={...state,error,health};
    const next=lose('reconnecting');
    reconnect=setTimeout(()=>{if(!disposed&&state.generation===next)void startStream().catch(()=>undefined);},options.reconnectDelayMs ?? LIVE_FEED_RETRY_MS);
  }
  function dropped(generation:number) {
    if(disposed||generation!==state.generation)return;
    lose('reconnecting');
    void startStream().catch(()=>undefined);
  }
  function connect(generation:number,onSnapshot?:(value:NavigationPublication)=>void,onError?:(error:Error)=>void) {
    const signal=controller.signal;
    closeStream=transport.connect(activeRequest,{frame(frame){
      if(disposed||signal.aborted||generation!==state.generation)return;
      try{const result=admitActive(frame,generation);if(frame.event==='snapshot'&&result&&onSnapshot){if(scopeOperation?.scope===activeRequest.scope_generation)scopeOperation=undefined;onSnapshot(result);}}
      catch(error){onError?.(error instanceof Error?error:new Error('Invalid navigation view'));failure(generation);}
    },error(){if(disposed||signal.aborted||generation!==state.generation)return;onError?.(new Error('Navigation stream unavailable'));failure(generation);},
    dropped(){if(disposed||signal.aborted||generation!==state.generation)return;dropped(generation);}},signal);
  }
  async function startStreamRaw():Promise<void> {
    if(disposed)return;
    const generation=lose('snapshot');
    activeRequest=request;
    const signal=controller.signal;
    await new Promise<void>((resolve,reject)=>{
      const abort=()=>{signal.removeEventListener('abort',abort);reject(new Error('Obsolete navigation read'));};
      signal.addEventListener('abort',abort,{once:true});
      connect(generation,()=>{signal.removeEventListener('abort',abort);resolve();},error=>{signal.removeEventListener('abort',abort);reject(error);});
    });
  }
  function replaceScopeRaw():Promise<void> {
    if(!state.effective?.runtimeCurrent || state.connection!=='subscribed')return startStreamRaw();
    cancelPending();clearTimeout(reconnect);
    const next=request;
    if(closeStream?.update?.(next))return new Promise<void>((resolve,reject)=>{sentScopes.push({scope:next,resolve,reject});});
    const token=scopeToken,scope=request,nextController=new AbortController();
    let buffered:ViewSnapshot|undefined;
    let activeGeneration:number|undefined;
    let pendingClose:ViewConnection=()=>{};
    return new Promise<void>((resolve,reject)=>{
      const abort=()=>{nextController.signal.removeEventListener('abort',abort);reject(new Error('Obsolete navigation scope'));};
      nextController.signal.addEventListener('abort',abort,{once:true});
      const failed=(error:Error)=>{
        if(disposed||nextController.signal.aborted)return;
        if(activeGeneration!==undefined){reject(error);failure(activeGeneration);return;}
        if(disposed||token!==scopeToken)return;
        cancelPending();
        state={...state,error:new NavigationRequestError(error.message,'unavailable'),health:{state:'reconnecting'}};emit();
        reconnect=setTimeout(()=>{if(!disposed)void replaceScope().catch(()=>undefined);},options.reconnectDelayMs??LIVE_FEED_RETRY_MS);
      };
      pendingScope={controller:nextController,close:()=>pendingClose()};
      pendingClose=transport.connect(scope,{frame(frame){
        if(disposed || nextController.signal.aborted)return;
        if(activeGeneration!==undefined){
          try{admitActive(frame,activeGeneration);}catch(error){failed(error instanceof Error?error:new Error('Invalid navigation view'));}
          return;
        }
        if(token!==scopeToken)return;
        try{
          if(frame.scope_generation!==scope.scope_generation || frame.event==='reset')throw new Error('Obsolete navigation scope');
          buffered=applyFrame(buffered,frame);
          if(retiredSessions.has(buffered.authority.delivery_session_id))throw new Error('Retired navigation authority');
          if(lastAuthority?.delivery_session_id===buffered.authority.delivery_session_id && compareRevision(buffered.authority.availability.generation,lastAuthority.availability.generation)<0)throw new Error('Obsolete navigation authority');
          if(current && sameDomain(buffered.coverage,current.coverage) && compareRevision(buffered.coverage.revision,current.coverage.revision)<0)return;
          const sameContent=current?.view_id===buffered.view_id && current.content_version===buffered.content_version && sameAuthority(current.authority,buffered.authority);
          dropSentScopes();controller.abort();closeStream?.();controller=nextController;closeStream=pendingClose;
          pendingScope=undefined;activeRequest=scope;activeGeneration=state.generation+(sameContent?0:1);
          const hadError=state.error!==null,previousHealth=state.health;state={...state,generation:activeGeneration,error:null};
          nextController.signal.removeEventListener('abort',abort);
          admit(buffered,activeGeneration,scope);buffered=undefined;if(scopeOperation?.scope===scope.scope_generation)scopeOperation=undefined;if(sameContent&&hadError&&previousHealth===state.health)emit();resolve();
        }catch(error){failed(error instanceof Error?error:new Error('Invalid navigation scope'));}
      },error(){failed(new Error('Navigation scope unavailable'));},
      dropped(){if(disposed||nextController.signal.aborted)return;if(activeGeneration!==undefined){reject(new Error('Navigation scope dropped'));dropped(activeGeneration);}}},nextController.signal);
    });
  }
  function scopeRead(start:()=>Promise<void>):Promise<void> {
    const scope=request;
    if(scopeOperation?.scope===scope.scope_generation)return scopeOperation.promise;
    let timer:ReturnType<typeof setTimeout>;
    const response=start();
    const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('Navigation scope timed out')),SCOPE_RESPONSE_TIMEOUT_MS);});
    const promise=Promise.race([response,deadline]).catch(async error=>{
      if(error.message!=='Navigation scope timed out')throw error;
      if(disposed || request.scope_generation!==scope.scope_generation)throw new Error('Obsolete navigation scope');
      const generation=lose('snapshot',true);
      const signal=controller.signal;
      let snapshotTimer:ReturnType<typeof setTimeout>;
      let abortSnapshot:()=>void;
      const timeout=new Promise<never>((_,reject)=>{
        abortSnapshot=()=>reject(new Error('Obsolete navigation scope'));
        signal.addEventListener('abort',abortSnapshot,{once:true});
        snapshotTimer=setTimeout(()=>reject(new Error('Navigation snapshot timed out')),SCOPE_RESPONSE_TIMEOUT_MS);
      });
      try {
        const value=await Promise.race([transport.snapshot(scope,signal),timeout]);
        if(disposed || signal.aborted || generation!==state.generation || request.scope_generation!==scope.scope_generation)throw new Error('Obsolete navigation scope');
        activeRequest=scope;
        admit(value,generation,scope);
        connect(generation);
      } catch(snapshotError) {
        if(!disposed && !signal.aborted && generation===state.generation && request.scope_generation===scope.scope_generation)
          failure(generation,new NavigationRequestError('Navigation view unavailable','unavailable'));
        throw snapshotError;
      } finally {clearTimeout(snapshotTimer!);signal.removeEventListener('abort',abortSnapshot!);}
    }).finally(()=>{clearTimeout(timer!);if(scopeOperation?.promise===promise)scopeOperation=undefined;});
    scopeOperation={scope:scope.scope_generation,promise};
    return promise;
  }
  function startStream():Promise<void> {return scopeRead(startStreamRaw);}
  function replaceScope():Promise<void> {return scopeRead(replaceScopeRaw);}
  function setDemand(name:string,demand:ViewDemand|undefined) {
    const previous=demands.get(name);
    if(demand)demands.set(name,demand);else demands.delete(name);
    try {refreshDemand();} catch(error) {if(previous)demands.set(name,previous);else demands.delete(name);throw error;}
  }
  function refreshDemand() {
    const base=defaultViewRequest(request.locale);
    const windows=new Map(base.windows.map(window=>[windowIdentity(window),window]));
    // A list on the screen wins over a read for a page that can open.
    const ahead=demands.get(PAGE_AHEAD_DEMAND);
    for(const entry of [...(ahead?[ahead]:[]),...[...demands.values()].filter(entry=>entry!==ahead)]) {
      if(entry.selected!==undefined){base.selected=entry.selected;base.selected_conversation_id=entry.selected_conversation_id??null;}
      for(const window of entry.windows)windows.set(windowIdentity(window),{...window});
    }
    base.windows=[...windows.values()];
    // A page change must not alter these windows, or cards leave the sidebar.
    const parents=base.windows.filter(window=>window.section==='rail_parents'||window.section==='settled');
    const page=base.windows.filter(window=>window.section==='children'||window.section==='unread');
    const priority=(a:ViewWindowRequest,b:ViewWindowRequest)=>
      Number(windowIdentity(b)===priorityWindow)-Number(windowIdentity(a)===priorityWindow);
    allocateRows(page.sort(priority),VIEW_ROW_BUDGET-allocateRows(parents,VIEW_ROW_BUDGET));
    if(priorityWindow)base.windows.sort(priority);
    if(JSON.stringify({...base,scope_generation:0})===JSON.stringify({...request,scope_generation:0}))return;
    const next={...base,scope_generation:request.scope_generation+1};
    if(utf8ByteLength(JSON.stringify(next))>128*1024)throw new Error('Navigation view request is too large');
    request=next;
    if(started&&!demandScheduled){demandScheduled=true;queueMicrotask(()=>{demandScheduled=false;if(!disposed)void replaceScope().catch(()=>undefined);});}
  }
  // Keep one page read separate from the live stream. Only the page that opens uses these rows.
  let ahead:ViewSnapshot|undefined;
  let aheadRead:AbortController|undefined;
  async function readAhead(windows:ViewWindowRequest[]) {
    aheadRead?.abort();
    ahead=undefined;
    const read=aheadRead=new AbortController();
    const rows=windows.map(window=>({...window}));
    allocateRows(rows,VIEW_ROW_BUDGET);
    const value=await transport.snapshot({...defaultViewRequest(request.locale),windows:rows},read.signal);
    if(!read.signal.aborted)ahead=value;
  }
  /** One window of a list, without the sidebar. Nothing comes when it is not from the server that feeds the live view. */
  async function readWindow(window:ViewWindowRequest,signal:AbortSignal) {
    const value=await transport.snapshot({...defaultViewRequest(request.locale),windows:[window]},signal);
    if(!current || !sameAuthority(value.authority,current.authority) || !sameDomain(value.coverage,current.coverage))return;
    return createNavigationKnowledge().accept(publication(value,0));
  }
  function aheadView() {
    if(!ahead || !current || !state.effective?.runtimeCurrent || !sameAuthority(ahead.authority,current.authority)
      || !sameDomain(ahead.coverage,current.coverage) || compareRevision(ahead.coverage.revision,current.coverage.revision)<0)return;
    return createNavigationKnowledge().accept(publication(ahead,0));
  }
  return {
    start(){if(started||disposed)return Promise.resolve();started=true;return startStream();},
    recover:()=>replaceScope(),setDemand,
    prioritizeWindow(window:ViewWindowRequest|undefined){if(!window)return;const identity=windowIdentity(window);if(priorityWindow!==identity){priorityWindow=identity;refreshDemand();}},
    getRequest:()=>request,readAhead,aheadView,readWindow,
    /** The row budget gives this window fewer rows than the screen asked for. */
    isCut(window:ViewWindowRequest):boolean {
      const identity=windowIdentity(window);
      const given=request.windows.find(entry=>windowIdentity(entry)===identity)?.limit ?? 0;
      return [...demands.values()].some(({windows})=>windows.some(entry=>windowIdentity(entry)===identity&&entry.limit>given));
    },
    getState:()=>state,
    subscribe(listener:(state:ScopedNavigationOwnerState)=>void){listeners.add(listener);listener(state);return()=>{listeners.delete(listener);};},
    invalidateDurableFact(conversationId:string,fact:DurableFact,boundary:number){const effective=knowledge.invalidateDurableFact(conversationId,fact,boundary);state={...state,effective};emit();},
    dispose(){if(disposed)return;disposed=true;aheadRead?.abort();scopeOperation=undefined;cancelPending();dropSentScopes();controller.abort();closeStream?.();clearTimeout(reconnect);knowledge.clear();state={...state,effective:undefined,publication:undefined,connection:'disposed',health:null};emit();listeners.clear();demands.clear();retiredSessions.clear();current=undefined;},
  };
}
