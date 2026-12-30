<script lang="ts">
  import { useQueryClient } from "@tanstack/svelte-query";
  import type { FoundConnectionView } from "../../../../server/connections/found_contracts";
  import { connectService } from "../../lib/connections/connect";
  import {
    canOfferConnect,
    copyFoundConnection,
    foundDisplayName,
    foundReason,
    foundWhere,
    isMissingEnvError,
    needsSignInDetail,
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
    items.filter((item) => {
      if (item.connected) return false;
      if (
        item.kind === "account_tool" &&
        item.known_service &&
        connectedServices.has(item.known_service.service)
      ) {
        return false;
      }
      return true;
    }),
  );
  const copyable = $derived(visible.filter((item) => item.copyable && !copiedIds[keyOf(item)]));
  const uncopyable = $derived(visible.filter((item) => !item.copyable));

  function openConnect(
    item: FoundConnectionView,
    options: { askKey?: boolean; mcpAddress?: string } = {},
  ): void {
    if (item.known_service) {
      connectService({
        service: item.known_service.service,
        name: item.known_service.name,
        ...(options.askKey ? { initialWay: "key" } : {}),
      });
      return;
    }
    connectService({
      service: null,
      name: foundDisplayName(item),
      mcpAddress: options.mcpAddress ?? (item.host ? `https://${item.host}/` : ""),
      initialWay: options.askKey || item.key_state === "elsewhere" ? "key" : "sign_in",
    });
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
      if (isMissingEnvError(cause)) {
        openConnect(item, { askKey: true });
      } else {
        const signIn = needsSignInDetail(cause);
        if (signIn) {
          openConnect(item, { askKey: false, mcpAddress: signIn.mcpAddress });
        } else {
          errors = { ...errors, [key]: errorMessage(cause) };
        }
      }
    } finally {
      busy = { ...busy, [key]: false };
    }
  }
</script>

{#if copyable.length}
  <div class="part">
    <h3>Connections that we can copy</h3>
    <p class="lead">The key comes too. Then every agent on every machine has the same connection.</p>
    {#each copyable.slice(0, copyShown.value) as item (keyOf(item))}
      {@const key = keyOf(item)}
      <div class="row" data-found-connection={item.id}>
        <ServiceIcon service={item.known_service?.service ?? `mcp:${item.host ?? item.name}`} name={foundDisplayName(item)} />
        <div class="info">
          <span class="name">{foundDisplayName(item)}</span>
          <span class="meta">
            {foundWhere(item)}{#if item.projects.length}{" · Copy makes it work for all agents."}{/if}
          </span>
          {#if errors[key]}<span class="error" role="alert">{errors[key]}</span>{/if}
        </div>
        <Button disabled={busy[key]} onclick={() => void doCopy(item)}>
          {busy[key] ? "Copying…" : errors[key] ? "Try again" : "Copy"}
        </Button>
      </div>
    {/each}
    {#if copyable.length > copyShown.value}
      <button type="button" class="disclosure-row more" onclick={() => { copyShown.value += 12; }}>Show more</button>
    {/if}
  </div>
{/if}

{#if uncopyable.length}
  <div class="part">
    <h3>Connections that we cannot copy</h3>
    <p class="lead">We recommend ours in their place, because every agent on every machine then has the same tools. These still work where they are, without the permissions on this page.</p>
    {#each uncopyable.slice(0, otherShown.value) as item (keyOf(item))}
      <div class="row" data-found-connection={item.id}>
        <ServiceIcon service={item.known_service?.service ?? `mcp:${item.host ?? item.name}`} name={foundDisplayName(item)} />
        <div class="info">
          <span class="name">{foundDisplayName(item)}</span>
          <span class="meta">{foundReason(item)}</span>
        </div>
        {#if canOfferConnect(item)}
          <Button onclick={() => openConnect(item)}>Connect</Button>
        {/if}
      </div>
    {/each}
    {#if uncopyable.length > otherShown.value}
      <button type="button" class="disclosure-row more" onclick={() => { otherShown.value += 12; }}>Show more</button>
    {/if}
  </div>
{/if}

<style>
  .part { margin-top:var(--space-4); }
  .part:first-child { margin-top:0; }
  h3 { margin:0 0 var(--space-1); padding:0 var(--space-4); font-size:var(--type-row); font-weight:600; color:var(--tone-primary); }
  .lead { margin:0 0 var(--space-2); padding:0 var(--space-4); font-size:var(--type-small); line-height:1.5; color:var(--tone-tertiary); text-wrap:pretty; }
  .row { display:flex; align-items:center; gap:9px; min-height:48px; padding:6px var(--space-4); border-radius:var(--radius-lg); }
  .info { flex:1; min-width:0; display:flex; flex-direction:column; gap:2px; }
  .name { font-size:var(--type-body); color:var(--tone-primary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .meta { font-size:var(--type-small); color:var(--tone-tertiary); overflow-wrap:anywhere; }
  .error { font-size:var(--type-small); color:var(--accent-error); }
  .more { position:relative; width:100%; min-height:42px; padding:0 var(--space-4) 0 calc(var(--space-4) + 25px); border:0; border-radius:var(--radius-lg); background:none; color:var(--tone-tertiary); font:var(--type-body) var(--font-ui); text-align:start; cursor:pointer; }
</style>
