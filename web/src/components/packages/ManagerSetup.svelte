<script lang="ts">
  import type { Package, PackageConnection, ManagerSetup } from "../../../../server/packages/contracts";
  import { createQuery } from "../../lib/createQuery";
  import { queries } from "../../lib/queryCatalogue";
  import { fetchJson } from "../../lib/api";
  import { mutateJson } from "../../lib/mutate";
  import { errorMessage } from "../../lib/ui";
  import { connectService } from "../../lib/connections/connect";
  import { warning, when, localWhen, stateOf } from "../../lib/packages/setup";
  import Button from "../Button.svelte";
  import ServiceIcon from "../connections/ServiceIcon.svelte";
  import SettingsSwitch from "../settings/SettingsSwitch.svelte";
  import SettingsSection from "../settings/SettingsSection.svelte";
  import { useQueryClient } from "@tanstack/svelte-query";

  let {source, managerId, title, chat=false, accounts={}, choose}:{
    source?: Package; managerId:string|null; title:string; chat?:boolean; accounts?:Record<string,string>;
    choose?:(name:string,id:string)=>void;
  }=$props();
  type Setup=ManagerSetup | null;
  const client=useQueryClient();
  const path=$derived("/api/managers/"+encodeURIComponent(managerId??"")+"/setup");
  const key=$derived(["manager-setup",managerId]);
  const local=createQuery(()=>({queryKey:key,queryFn:()=>fetchJson<Setup>(path),enabled:!!managerId,
    refetchInterval: query => query.state.data?.scripts.some(s=>s.hired?.state==="testing")?1000:false}));
  const connected=createQuery(()=>queries.connections());
  const catalog=createQuery(()=>queries.connectionCatalog());
  const all=$derived(connected.data?.accounts??[]);
  const nameOf=(service:string)=>catalog.data?.byId.get(service)?.name??service;
  const jobs=$derived(managerId ? local.data?.jobs??[] : source?.connections??[]);
  const scripts=$derived(managerId ? (local.data?.scripts??[]).map(s=>({...s,source:s.text,line:localWhen(s.timing,s.every_seconds)+". "+s.hired?.description})) :
    (source?.scripts??[]).map(s=>({...s,id:s.name,line:when(s.schedule)+". "+s.description,on:false,hired:undefined})));
  const on=$derived(scripts.filter(s=>s.on).length);
  let error=$state("");
  let busy=$state(false);
  let expanded=$state("");
  let code=$state("");
  async function change(body:Record<string,unknown>) {
    busy=true; error="";
    try {
      const result=await mutateJson<Setup>(path,{method:"POST",body});
      client.setQueryData(key,result);
      await client.invalidateQueries({queryKey:["watches"]});
    } catch(e){ error=errorMessage(e); }
    finally {busy=false;}
  }
  function select(job:PackageConnection,id:string){
    expanded="";
    if(managerId) void change({job:job.name,account:id});
    else choose?.(job.name,id);
  }
  function selected(job:PackageConnection){
    if(managerId) return local.data?.jobs.find(j=>j.name===job.name)?.selected;
    const matches=all.filter(a=>job.services.includes(a.service)&&a.state==="active");
    return all.find(a=>a.account_id===accounts[job.name])??(matches.length===1?matches[0]:null);
  }
  function connect(job:PackageConnection,service:string,id?:string){
    const account=all.find(a=>a.account_id===id);
    connectService({service,name:nameOf(service),account,onconnected:next=>{
      if(next) select(job,next);
      void client.invalidateQueries({queryKey:queries.connections().queryKey});
    }});
  }
</script>

{#snippet buttons(job:PackageConnection)}
  {@const current=selected(job)}
  {@const open=expanded===job.name}
  <div class="actions">
    {#if chat}<Button variant="ghost" disabled={busy} onclick={()=>change({job:job.name,decline:true})}>No</Button>{/if}
    {#if current && !open}
      {#if current.state==="signed_out"}
        <small>Signed out</small><Button onclick={()=>connect(job,current.service,current.account_id)}>Sign in again</Button>
      {/if}
      <button class="account" type="button" aria-expanded={open} onclick={()=>expanded=job.name}>
        <ServiceIcon service={current.service} name={current.service_name}/><span>{current.name??current.service_name}</span>{current.state==="active"?"✓":"⌄"}
      </button>
    {:else}
      {#if !chat && !open}<small>{job.services.length>1?"Connect one":"Connect"}</small>{/if}
      {#each job.services.length>4&&!open?job.services.slice(0,2):job.services as service}
        {@const matches=all.filter(a=>a.service===service)}
        {#each matches as account}
          <Button onclick={()=>account.state==="active"?select(job,account.account_id):connect(job,service,account.account_id)}>
            <ServiceIcon {service} name={nameOf(service)}/><span class="short">{account.name??nameOf(service)}</span>{account.state==="signed_out"?"Sign in again":""}
          </Button>
        {/each}
        <Button onclick={()=>connect(job,service)}><ServiceIcon {service} name={nameOf(service)}/>{matches.length?"Another "+nameOf(service)+" account":nameOf(service)}</Button>
      {/each}
      {#if open}<Button variant="ghost" onclick={()=>expanded=""}>Close</Button>
      {:else if job.services.length>4}<Button onclick={()=>expanded=job.name}>More</Button>{/if}
    {/if}
  </div>
{/snippet}
{#snippet rows()}
  {#each scripts as script (script.id)}
    {@const failed=script.hired?.state==="failed"}
    <div class="entry">
      <div class="line">
        <button type="button" class="disclosure" aria-expanded={code===script.id} onclick={()=>code=code===script.id?"":script.id}>
          <span class="label">{script.name} <span aria-hidden="true">{code===script.id?"⌃":"⌄"}</span></span>
          <span class="copy">{failed?"It is off. "+title+" repairs it, and then you can switch it on.":script.line}</span>
        </button>
        {#if managerId}
          <small role="status" class:failed>{stateOf(script.hired)}</small>
          <SettingsSwitch checked={script.on} label={script.name} disabled={busy} onchange={on=>change({script:script.id,on,text:script.source})}/>
        {/if}
      </div>
      {#if code===script.id}<pre><code>{script.source}</code></pre>{/if}
    </div>
  {/each}
{/snippet}
{#if chat}
  {#each local.data?.jobs??[] as job (job.name)}
    {#if job.asked}
      {@const heading="Connect your "+job.name.toLowerCase()}
      {#if job.declined || job.selected?.state==="active"}
        <p class="settled">{heading} · {job.declined?"Not connected":job.selected?.service_name+" is connected"}</p>
      {:else}
        <section class="card"><h3>{heading}</h3><p>{job.purpose}</p>{@render buttons(job)}</section>
      {/if}
    {/if}
  {/each}
  {#if scripts.length}
    {#if local.data?.done}
      <p class="settled">Scripts · {on===0?"All off":on===scripts.length?"All on":on+" of "+scripts.length+" on"}</p>
    {:else}
      <section class="card"><h3>Switch on the scripts that you want</h3><p>{warning}</p>
        <div class="well">{@render rows()}</div>
        <div class="actions"><Button variant="primary" disabled={busy} onclick={()=>change({done:true})}>Done</Button></div>
      </section>
    {/if}
  {/if}
{:else}
  {#if jobs.length}
    <SettingsSection title="Connections">
      {#each jobs as job (job.name)}
        <div class="entry connection">
          <div class="info"><span class="label">{job.name} {#if job.optional}<small>Optional</small>{/if}</span><span class="copy">{job.purpose}</span></div>
          {@render buttons(job)}
        </div>
      {/each}
    </SettingsSection>
  {/if}
  {#if scripts.length}
    <div data-scripts><SettingsSection title="Scripts" note={warning}>{@render rows()}</SettingsSection></div>
  {/if}
{/if}
{#if error || local.error}<p role="alert">{error||errorMessage(local.error)}</p>{/if}

<style>
  .entry{padding:var(--space-4) var(--page-card-pad);min-width:0}
  .entry+.entry{border-top:1px solid rgb(var(--lift-rgb) / 8%)}
  .connection,.line,.actions,.account{display:flex;align-items:center;gap:var(--space-3)}
  .connection,.line{justify-content:space-between}
  .actions{gap:6px;flex-wrap:wrap;justify-content:flex-end;min-width:0}
  .actions :global(.button){max-width:100%}
  .short,.account span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:18ch}
  .info,.disclosure{flex:1;min-width:0;overflow-wrap:anywhere}
  button{font:inherit;background:none;border:0;text-align:left;color:inherit;padding:0;cursor:pointer}
  .label,h3{font-size:var(--type-row);font-weight:var(--weight-page-lead);color:var(--tone-primary);margin:0}
  .copy,p,small{font-size:var(--type-small);color:var(--tone-secondary);line-height:1.5}
  .copy{display:block;margin-top:3px}
  small{font-weight:400}
  .failed,[role=alert]{color:var(--accent-error)}
  pre,.well{border-radius:var(--radius-md);background:var(--surface-recessed);margin:var(--space-3) 0 0}
  pre{padding:12px 16px;overflow-x:auto;font:12.5px/1.6 var(--cv-mono,monospace)}
  .card{padding:var(--page-card-pad);background:var(--page-card-fill);border-radius:var(--page-card-radius);margin-block:var(--space-3);min-width:0}
  .card .actions{margin-top:16px}
  .well pre{background:var(--page-card-fill)}
  .settled{margin:4px 0}
  [data-scripts]{scroll-margin-top:80px}
  @media(max-width:720px){.connection{flex-direction:column;align-items:stretch}.actions{justify-content:flex-start}.actions :global(.button){min-height:40px}.line{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 16px}.line small{grid-column:1;grid-row:2}.line :global(.settings-switch){grid-column:2;grid-row:1/3}.line small:empty{display:none}}
</style>
