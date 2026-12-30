<script lang="ts">
  import SourceArchive from "./SourceArchive.svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { MAC_SOURCES } from "../../../../server/memory/contracts";
  import { connectMac, MAC_SOURCE_NAMES, type MacSource } from "../../lib/memory/macSources";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import StoppedRowKey from "../connections/StoppedRowKey.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";
  import SettingsSwitchRow from "../settings/SettingsSwitchRow.svelte";
  import MacSourceIcon from "./MacSourceIcon.svelte";
  import type MacSourceSheet from "./MacSourceSheet.svelte";

  /* The rows of iMessage and Apple Contacts, for the list of accounts. The setup and the page show the same rows. */
  let { sheet }: { /** It stands outside the list, because the line between two rows needs them side by side. */ sheet: MacSourceSheet | undefined } = $props();
  const memory = createQuery(() => queries.memory());
  const view = $derived(memory.data);
  async function turn(source: MacSource, machine_id: string | null): Promise<void> {
    await connectMac(source, machine_id);
    await memory.refetch();
  }
</script>

{#if view?.mac_sources}
  {#each MAC_SOURCES as source (source)}
    {@const name = MAC_SOURCE_NAMES[source]}
    {@const chosen = view.mac_sources[source]}
    {#snippet lead()}<MacSourceIcon {source} size={20} />{/snippet}
    {#if chosen === null}
      <SettingsRow label={name} {lead} rowId={`memory:${source}`}>
        {#snippet control()}<Button variant="ghost" aria-label={`Connect ${name}`} onclick={() => sheet?.connect(source)}>Connect</Button>{/snippet}
      </SettingsRow>
    {:else if chosen.on && ["not_asked", "no_access", "failed"].includes(chosen.state.kind)}
      {@const [state, action] = chosen.state.kind === "failed" ? ["Stopped", "Try again"] : ["No access", "Allow"]}
      <SettingsRow label={name} description={chosen.machine_name} {lead} rowId={`memory:${source}`}>
        {#snippet actions()}<span class="allow"><StoppedRowKey {name} {state} {action} onclick={() => sheet?.follow(source)} /></span>{/snippet}
      </SettingsRow>
    {:else}
      <SettingsSwitchRow label={name} switchLabel={`Learn from ${name}`} {lead} rowId={`memory:${source}`} checked={chosen.on}
        save={on => turn(source, on ? chosen.machine_id : null)}>
        {#snippet description()}{chosen.machine_name}{chosen.on && chosen.state.kind === "away" ? ", away" : ""} <SourceArchive source={source === "imessage" ? "messages" : "contacts-mac"} {name} />{/snippet}
      </SettingsSwitchRow>
    {/if}
  {/each}
{/if}

<style>
  .allow { display:flex; margin:-10px calc(-1 * var(--space-4)) -10px 0; }
  @media (max-width:720px) { .allow { margin:0 0 -10px calc(-1 * var(--space-2)); } }
</style>
