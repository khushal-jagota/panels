<script lang="ts">
  import type { Package, PackageConnection, PackageScript, PackageText } from "../../../../server/packages/contracts";
  import { createQuery } from "../../lib/createQuery";
  import { queries } from "../../lib/queryCatalogue";
  import { sendAnswers } from "../../lib/sendAnswers";
  import { when, unsupported } from "../../lib/packages/setup";
  import Button from "../Button.svelte";
  import ServiceIcon from "../connections/ServiceIcon.svelte";
  import SettingsSection from "../settings/SettingsSection.svelte";

  let { source, managerId, save, busy }: {
    source: Package; managerId: string; save: (change: Partial<PackageText>)=>Promise<void>; busy:boolean;
  } = $props();
  const catalog = createQuery(()=>queries.connectionCatalog());
  const jobs = $derived(source.connections ?? []);
  const scripts = $derived(source.scripts ?? []);
  const label = (id:string)=>catalog.data?.byId.get(id)?.name ?? id;
  let searching = $state("");
  let search = $state("");
  let asked = $state<string[]>([]);
  const requestId = (script: PackageScript, missing: string) => JSON.stringify([script.name, missing]);
  let problem = $state("");
  function update(job:PackageConnection, edit:Partial<PackageConnection>|null){
    searching="";
    void save({connections:jobs.flatMap(j=>j.name!==job.name?[j]:edit?[{...j,...edit}]:[])});
  }
  function toggle(script:PackageScript){
    void save({scripts:scripts.map(s=>s.name===script.name?{...s,omitted:!s.omitted}:s)});
  }
  async function ask(script:PackageScript, missing:string){
    problem="";
    const failure=await sendAnswers({kind:"manager",id:managerId}, "Please add "+label(missing)+" to "+script.name+" in the copy for others. Check the code, update the services it can read and save the repaired draft.");
    if(failure) problem=failure; else asked.push(requestId(script, missing));
  }
</script>

{#if jobs.length}
  <SettingsSection title="Connections" note="Each person connects their own account. Yours is not in the copy.">
    {#each jobs as job (job.name)}
      <div class="row">
        <div class="line"><strong>{job.name}</strong>
          <select aria-label={job.name+" requirement"} value={job.optional?"optional":"needed"} disabled={busy}
            onchange={e=>update(job,e.currentTarget.value==="remove"?null:{optional:e.currentTarget.value==="optional"})}>
            <option value="needed">Needed</option><option value="optional">Optional</option><option value="remove">Remove</option>
          </select>
        </div>
        <p>{job.purpose}</p>
        <div class="line">
          {#each job.services as id}
            <span class="service"><ServiceIcon service={id} name={label(id)}/>{label(id)}
              {#if job.services.length>1}<button aria-label={"Remove "+label(id)} disabled={busy} onclick={()=>update(job,{services:job.services.filter(s=>s!==id)})}>×</button>{/if}
            </span>
          {/each}
          <Button variant="ghost" disabled={busy} onclick={()=>{search="";searching=searching===job.name?"":job.name;}}>or another…</Button>
        </div>
        {#if searching===job.name}
          <div class="search">
            <input type="search" aria-label="Find a service" placeholder="Find a service" bind:value={search}/>
            {#each catalog.data?.services.filter(s=>!job.services.includes(s.service)&&[s.name,...s.aliases].join(" ").toLowerCase().includes(search.trim().toLowerCase()))??[] as s (s.service)}
              <button onclick={()=>update(job,{services:[...job.services,s.service]})}><ServiceIcon service={s.service} name={s.name}/>{s.name}</button>
            {:else}<p>{catalog.isPending?"Loading…":catalog.error?"Could not load services.":"No matching services."}</p>{/each}
          </div>
        {/if}
      </div>
    {/each}
  </SettingsSection>
{/if}
{#if scripts.length}
  <div data-scripts>
    <SettingsSection title="Scripts" note="They come from your Manager. Each person reads them and switches them on.">
      {#each scripts as script (script.name)}
        {@const missing=unsupported(source,script)}
        <div class="row">
          <details>
            <summary><strong>{script.name}</strong>{script.omitted?" · Left out":""}
              <p class:bad={!!missing}>{missing?"It cannot read "+label(missing)+" yet.":when(script.schedule)+". "+script.description}</p>
            </summary>
            <pre><code>{script.source}</code></pre>
            <Button disabled={busy} variant="ghost" onclick={()=>toggle(script)}>{script.omitted?"Put back":"Leave out"}</Button>
          </details>
          {#if missing}
            <Button disabled={busy||asked.includes(requestId(script, missing))} onclick={()=>ask(script,missing)}>{asked.includes(requestId(script, missing))?source.title+" works on it…":"Ask "+source.title+" to add "+label(missing)}</Button>
          {/if}
        </div>
      {/each}
    </SettingsSection>
  </div>
{/if}
{#if problem}<p role="alert">{problem}</p>{/if}

<style>
  .row{padding:var(--space-4) var(--page-card-pad);min-width:0}
  .row+.row{border-top:1px solid rgb(var(--lift-rgb) / 8%)}
  .line,.service,.search button{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .service,select,input{border-radius:var(--radius-md);background:var(--surface-input);padding:7px 10px}
  button,input,select{border:0;color:inherit;font:inherit}
  button{background:none;padding:0}
  button,select,summary{cursor:pointer}
  strong{font-size:var(--type-row);font-weight:var(--weight-page-lead)}
  p,select,.service{font-size:var(--type-small);color:var(--tone-secondary)}
  p{margin:5px 0 10px;overflow-wrap:anywhere}
  .bad,[role=alert]{color:var(--accent-error)}
  pre,.search{background:var(--surface-recessed);padding:12px;overflow:auto;border-radius:var(--radius-md);margin:10px 0}
  pre{font:12.5px/1.6 var(--cv-mono,monospace)}
  .search{max-height:260px}
  .search button,input{width:100%;padding:10px}
  .search button:hover{background:var(--surface-hover)}
</style>
