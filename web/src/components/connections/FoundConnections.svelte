<script lang="ts">
  import { useQueryClient } from "@tanstack/svelte-query";
  import type { FoundConnectionView } from "../../../../server/connections/found_contracts";
  import {
    canOfferConnect,
    connectFound,
    asksThePerson,
    copyRefusal,
    copyFoundConnection,
    foundNames,
    foundReason,
    foundWhere,
  } from "../../lib/connections/found.svelte";
  import { kept } from "../../lib/keptPage.svelte";
  import { queries } from "../../lib/queryCatalogue";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import ServiceIcon from "./ServiceIcon.svelte";

  let {
    items,
    connectedServices,
    oncopied,
  }: {
    items: readonly FoundConnectionView[];
    connectedServices: ReadonlySet<string>;
    oncopied?: () => void;
  } = $props();

  const queryClient = useQueryClient();
  const copyShown = kept("found-copy-connections-count", 4);
  const otherShown = kept("found-other-connections-count", 6);
  let busy = $state<Record<string, boolean>>({});
  let copiedIds = $state<Record<string, boolean>>({});
  let errors = $state<Record<string, string>>({});

  const keyOf = (item: FoundConnectionView) => `${item.machine_id}:${item.id}`;
  const visible = $derived(
    items.filter(
      (item) =>
        item.kind !== "account_tool" ||
        !item.known_service ||
        !connectedServices.has(item.known_service.service),
    ),
  );
  const copyable = $derived(visible.filter((item) => item.copyable));
  const uncopyable = $derived(visible.filter((item) => !item.copyable));

  const nameOf = $derived(foundNames(visible));
  function connect(item: FoundConnectionView, refusal = {}): void {
    connectFound(item, () => {
      copiedIds = { ...copiedIds, [keyOf(item)]: true };
      oncopied?.();
    }, refusal);
  }

  async function doCopy(item: FoundConnectionView): Promise<void> {
    const key = keyOf(item);
    busy = { ...busy, [key]: true };
    const nextErrors = { ...errors };
    delete nextErrors[key];
    errors = nextErrors;
    try {
      await copyFoundConnection(item);
      copiedIds = { ...copiedIds, [key]: true };
      await queryClient.invalidateQueries({ queryKey: queries.connections().queryKey });
      oncopied?.();
    } catch (cause) {
      if (asksThePerson(cause)) connect(item, copyRefusal(cause));
      else {
        errors = { ...errors, [key]: errorMessage(cause) };
        if (copyRefusal(cause).code === "changed") oncopied?.();
      }
    } finally {
      busy = { ...busy, [key]: false };
    }
  }
</script>

{#snippet row(item: FoundConnectionView)}
  {@const key = keyOf(item)}
  <div class="found" data-found-connection={item.id}>
    <div class="row">
      <ServiceIcon service={item.known_service?.service ?? `mcp:${item.host ?? item.name}`} name={nameOf(item)} />
      <span class="name">{nameOf(item)}</span>
      <span class="meta">{item.copyable ? foundWhere(item) : foundReason(item)}</span>
      {#if item.connected || copiedIds[key]}<span class="is">Connected</span>
      {:else if item.copyable}
        <Button disabled={busy[key]} aria-label={`Copy ${nameOf(item)}`} onclick={() => void doCopy(item)}>
          {busy[key] ? "Copying…" : errors[key] ? "Try again" : "Copy"}
        </Button>
      {:else if canOfferConnect(item)}<Button aria-label={`Connect ${nameOf(item)}`} disabled={busy[key]} onclick={() => { if (item.known_service) connect(item); else void doCopy(item); }}>Connect</Button>{/if}
    </div>
    {#if errors[key]}<p class="error" role="alert">{errors[key]}</p>{/if}
  </div>
{/snippet}

{#if copyable.length}
  <div class="part">
    <h3>Connections that we can copy</h3>
    <p>The key comes too. Then every agent on every machine has the same connection.</p>
    {#each copyable.slice(0, copyShown.value) as item (keyOf(item))}{@render row(item)}{/each}
    {#if copyable.length > copyShown.value}
      <button type="button" class="disclosure-row more" onclick={() => { copyShown.value += 12; }}>Show more</button>
    {/if}
  </div>
{/if}

{#if uncopyable.length}
  <div class="part">
    <h3>Connections that we cannot copy</h3>
    <p>We recommend ours in their place, because every agent on every machine then has the same tools. One that is not connected here still works for your staff where it is, without the permissions on this page. One that is connected here works only for you, unless its row above says "Old copy on".</p>
    {#each uncopyable.slice(0, otherShown.value) as item (keyOf(item))}{@render row(item)}{/each}
    {#if uncopyable.length > otherShown.value}
      <button type="button" class="disclosure-row more" onclick={() => { otherShown.value += 12; }}>Show more</button>
    {/if}
  </div>
{/if}

<style>
  .part { margin-top:var(--space-6); }
  h3 { margin:0; padding:0 var(--space-4); font-size:var(--type-row); font-weight:500; line-height:var(--button-height); color:var(--tone-secondary); }
  p { margin:0; padding:0 var(--space-4) var(--space-2); max-width:76ch; font-size:var(--type-small); line-height:1.5; color:var(--tone-tertiary); text-wrap:pretty; }
  .row { display:flex; align-items:center; gap:9px; min-height:42px; padding:0 var(--space-4); font-size:var(--type-body); color:var(--tone-primary); }
  .name { flex:0 0 auto; max-width:55%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .meta { min-width:0; margin-left:auto; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:var(--type-small); color:var(--tone-tertiary); }
  .row > :global(.button) { flex:none; margin-left:3px; }
  .is { flex:none; margin-left:3px; font-size:var(--type-small); color:var(--tone-secondary); }
  .error { color:var(--accent-error); }
  .more { position:relative; width:100%; min-height:42px; padding:0 var(--space-4) 0 calc(var(--space-4) + 25px); border:0; border-radius:var(--radius-lg); background:none; color:var(--tone-tertiary); font:var(--type-body) var(--font-ui); text-align:start; cursor:pointer; }
  /* The reason must stay readable on a phone. */
  @media (max-width:720px) {
    .row { display:grid; grid-template-columns:16px minmax(0, 1fr) auto; row-gap:0; padding-block:var(--space-2); }
    .name { max-width:none; }
    .meta { grid-area:2 / 2 / auto / 3; margin:0; white-space:normal; }
    .row > :global(.button), .is { grid-area:1 / 3 / span 2 / auto; }
  }
</style>
