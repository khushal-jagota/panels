<script lang="ts">
  import { PERSONAL_WHATSAPP } from "../../../../server/shared/message_replies";
  import { createQuery } from "@tanstack/svelte-query";
  import { onDestroy, tick } from "svelte";
  import type { ConnectionAccount } from "../../../../server/shared/connections";
  import { findServices } from "../../lib/connections/catalog";
  import { connectService } from "../../lib/connections/connect";
  import { loginNotEnded } from "../../lib/connections/loginNotEnded";
  import { showStopped } from "../../lib/connections/stopped";
  import { queries } from "../../lib/queryCatalogue";
  import AgentSignInRow from "../cloud/AgentSignInRow.svelte";
  import CloudSellerRow from "../cloud/CloudSellerRow.svelte";
  import { cloudAccount, ownSignIns, signInLabel } from "../../lib/cloud/words";
  import Button from "../Button.svelte";
  import ConnectionDangerousMode from "../connections/ConnectionDangerousMode.svelte";
  import Fold from "../connections/Fold.svelte";
  import SavedKeys from "../connections/SavedKeys.svelte";
  import RowSkeletons from "../connections/RowSkeletons.svelte";
  import ServiceIcon from "../connections/ServiceIcon.svelte";
  import GoogleApiNotice from "../connections/GoogleApiNotice.svelte";
  import ServiceRow from "../connections/ServiceRow.svelte";
  import PersonalSkills from "../skills/PersonalSkills.svelte";
  import SettingsPage from "./SettingsPage.svelte";

  /* Every service that agents can use, and the full list of services to add. */
  const FIRST_ROWS = 6;
  const MORE_ROWS = 12;
  const connections = createQuery(() => queries.connections());
  const signIns = createQuery(() => queries.agentSignIns());
  const drivers = createQuery(() => queries.drivers());
  const catalog = createQuery(() => queries.connectionCatalog());
  let search = $state("");
  let category = $state<string | null>(null);
  let rows = $state(FIRST_ROWS);
  const services = $derived.by(() => {
    const groups = new Map<string, ConnectionAccount[]>();
    for (const account of connections.data?.accounts ?? []) groups.set(account.service, [...groups.get(account.service) ?? [], account]);
    return [...groups.values()].sort((a, b) => a[0]!.service_name.localeCompare(b[0]!.service_name));
  });
  /** The services, and the sign-ins that the home keeps for agents, in one order. */
  const rowsConnected = $derived([
    ...(connections.data?.cloud_accounts ?? []).map(account => ({ key: account.account_id, name: account.service_name, cloudAccount: account })),
    ...services.map(accounts => ({ key: accounts[0]!.service, name: accounts[0]!.service_name, accounts })),
    ...ownSignIns(signIns.data?.sign_ins ?? []).map(signIn => ({ key: `agent:${signIn.backend_key}`, ...cloudAccount(signIn.backend_key, drivers.data?.drivers, signIn), account: signInLabel(signIn, drivers.data?.drivers), signIn })),
  ].sort((a, b) => a.name.localeCompare(b.name)));
  const connected = $derived(new Set(services.map(accounts => accounts[0]!.service)));
  const found = $derived(catalog.data ? findServices(catalog.data, { search, category, connected }) : []);
  const chips = $derived([{ label: "Popular", value: null }, ...(catalog.data?.groups ?? []).map(({ name }) => ({ label: name, value: name }))]);

  onDestroy(() => loginNotEnded.set(null));
  let page: HTMLElement;
  let flash = $state(false);
  $effect(() => {
    if (!$showStopped || connections.data === undefined) return;
    showStopped.set(false);
    void tick().then(() => {
      flash = true;
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
      page.querySelector("[data-stopped]")?.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
      setTimeout(() => { flash = false; }, 1300);
    });
  });
</script>

<SettingsPage title="Skills and connections">
  <div class="connections" bind:this={page}>
    <PersonalSkills />
    <section>
      <h2>Connected</h2>
      <p class="about">Sign in once, and agents on every machine can use it. Disconnect signs them all out.</p>
      {#if $loginNotEnded}
        <p class="not-ended" role="alert">{$loginNotEnded.name} is disconnected here, but {$loginNotEnded.name} did not confirm that the login ended. Remove "{$loginNotEnded.login}" <a href={$loginNotEnded.page} target="_blank" rel="noreferrer">on {$loginNotEnded.name} ↗</a>.{#if $loginNotEnded.also}{" "}{$loginNotEnded.also}{/if}</p>
      {/if}
      {#if connections.isError && !connections.data}
        <div class="note" role="alert"><span>Could not load your connections.</span><Button disabled={connections.isFetching} onclick={() => void connections.refetch()}>Try again</Button></div>
      {:else if !connections.data}
        <RowSkeletons rows={2} icon label="Loading your connections…" />
      {:else if rowsConnected.length === 0}
        <p class="empty">Nothing is connected yet.</p>
      {:else}
        {#each rowsConnected as row (row.key)}
          {#if "signIn" in row}<AgentSignInRow signIn={row.signIn} name={row.name} icon={row.icon} account={row.account} />
          {:else if "cloudAccount" in row}<CloudSellerRow account={row.cloudAccount} />
          {:else}
            {@const stopped = row.accounts.some(account => account.state === "signed_out" || account.google_api)}
            <div data-stopped={stopped ? "" : undefined}>
              <ServiceRow accounts={row.accounts} flash={flash && stopped} />
              {#each row.accounts as account (account.account_id)}
                {#if account.google_api}<GoogleApiNotice {account} />{/if}
              {/each}
            </div>
          {/if}
        {/each}
      {/if}
    </section>
    <ConnectionDangerousMode rowId="connections:dangerous-mode" />
    <section>
      <h2>Keys</h2>
      <SavedKeys />
    </section>
    <section>
      <h2>Add a service</h2>
      <label class="settings-search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4 4" /></svg>
        <input type="search" placeholder={catalog.data ? `Search ${catalog.data.services.length.toLocaleString("en-US")} services` : "Search services"} aria-label="Search services" autocomplete="off"
          bind:value={search} oninput={() => { rows = FIRST_ROWS; }} />
      </label>
      <Fold open={!search.trim()}>
        <div class="chips" role="group" aria-label="Categories">
          {#each chips as chip (chip.label)}<button type="button" aria-pressed={category === chip.value} onclick={() => { category = chip.value; rows = FIRST_ROWS; }}>{chip.label}</button>{/each}
        </div>
      </Fold>
      {#if catalog.isError && !catalog.data}
        <div class="note" role="alert"><span>Could not load the services.</span><Button disabled={catalog.isFetching} onclick={() => void catalog.refetch()}>Try again</Button></div>
      {:else if !catalog.data}
        <RowSkeletons rows={FIRST_ROWS} icon label="Loading the services…" />
      {:else}
        {#key `${category}`}<div class="results">
          {#each found.slice(0, rows) as item (item.service)}
            <button type="button" class="service disclosure-row" data-service={item.service} onclick={() => connectService({ service: item.service, name: item.name })}>
              <ServiceIcon service={item.service} name={item.name} /><span class="name">{item.name}</span><span class="act">{item.service === PERSONAL_WHATSAPP ? "Scan a code" : connected.has(item.service) ? "Add account" : "Connect"}</span>
            </button>
          {/each}
        </div>{/key}
        {#if found.length === 0}<p class="empty">No service has that name.</p>{/if}
        {#if found.length > rows}<button type="button" class="service disclosure-row more" onclick={() => { rows += MORE_ROWS; }}>Show more</button>{/if}
      {/if}
      <button type="button" class="service disclosure-row" onclick={() => connectService({ service: null, name: "Something else" })}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13" /></svg>
        <span class="name">Something else</span><span class="meta">By its MCP address</span>
      </button>
    </section>
  </div>
</SettingsPage>

<style>
  /* A row's words stand on the text line of the page, and its key reaches past it. */
  .connections { margin:0 calc(-1 * var(--space-4)); }
  section { margin-top:var(--page-block-gap); }
  section:first-child { margin-top:0; }
  .connections > :global(.connection-switch) { margin-inline:var(--space-4); }
  h2 { margin:0 0 var(--space-1); padding:0 var(--space-4); font-size:var(--type-page-section); font-weight:var(--weight-page-section); color:var(--tone-primary); }
  .settings-search { margin:0 var(--space-4) var(--space-2); }
  .chips { display:flex; flex-wrap:wrap; gap:6px; padding:0 var(--space-4) var(--space-2); }
  .chips button { min-height:26px; padding:2px var(--space-3); border:0; border-radius:var(--radius-pill); background:var(--surface-input); color:var(--tone-tertiary); font-family:var(--font-ui); font-size:var(--type-small); cursor:pointer; transition:background-color var(--motion-base) var(--motion-ease), color var(--motion-base) var(--motion-ease); }
  .chips button:hover { color:var(--tone-strong); }
  .chips button[aria-pressed="true"] { background:var(--button-primary-fill); color:var(--button-primary-ink); }
  .results { animation:results-in var(--motion-base) var(--motion-ease); }
  @keyframes results-in { from { opacity:.25; } }
  .service { position:relative; display:flex; align-items:center; gap:9px; width:100%; min-height:42px; padding:0 var(--space-4); border:0; border-radius:var(--radius-lg); background:none; color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-body); text-align:start; cursor:pointer; }
  .service svg { flex:none; width:16px; height:16px; color:var(--tone-tertiary); }
  .more { padding-left:calc(var(--space-4) + 25px); color:var(--tone-tertiary); }
  .name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .act, .meta { font-size:var(--type-small); color:var(--tone-tertiary); }
  .empty, .note { display:flex; align-items:center; justify-content:space-between; gap:var(--space-3); min-height:42px; margin:0; padding:0 var(--space-4); font-size:var(--type-row); color:var(--tone-tertiary); }
  .about, .not-ended { margin:0 0 var(--space-2); padding:0 var(--space-4); font-size:var(--type-row); color:var(--tone-secondary); }
  .about { color:var(--tone-tertiary); }
  .not-ended a { color:var(--tone-strong); }
  @media (max-width:720px) { .chips button { min-height:34px; } }
  @media (prefers-reduced-motion:reduce) { .results { animation:none; } .chips button { transition:none; } }
</style>
