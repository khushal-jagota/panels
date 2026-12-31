<script lang="ts">
  import type { Snippet } from "svelte";
  import type { MemoryAccount } from "../../../../server/memory_sources/contracts";
  import { connectService } from "../../lib/connections/connect";
  import { lacksAccess, macLine, NO_ACCESS } from "../../lib/connections/mac";
  import { changeSources, COULD_NOT_READ, MAC_SOURCES } from "../../lib/memory/sources";
  import Button from "../Button.svelte";
  import StoppedRowKey from "../connections/StoppedRowKey.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";
  import SettingsSwitchRow from "../settings/SettingsSwitchRow.svelte";
  import MacSourceIcon from "./MacSourceIcon.svelte";
  import SourceArchive from "./SourceArchive.svelte";

  /* The rows of iMessage and Apple Contacts. Both come from the one iMessage connection of a Mac. */
  let { accounts, learns }: { accounts: readonly MemoryAccount[]; /** The end of the connect sheet, for each source. */ learns: Record<"imessage" | "contacts", Snippet<[string]>> } = $props();
  const connect = (source: typeof MAC_SOURCES[number], account?: MemoryAccount) =>
    connectService({ service: "imessage", name: "iMessage", right: source.right, connected: learns[source.id],
      ...(account ? { account: { account_id: account.account_id, name: account.name, auth_type: "custom_credential", state: account.state } } : {}) });
</script>

{#each accounts.length ? accounts : [undefined] as account (account?.account_id)}
  {#each MAC_SOURCES as source (source.id)}
    {@const mac = account?.state === "active" ? account.mac : undefined}
    {@const rowId = `memory:${source.id}${accounts.length > 1 ? `:${account!.account_id}` : ""}`}
    {#snippet lead()}<MacSourceIcon source={source.id} size={20} />{/snippet}
    {#if !account || !mac}
      <SettingsRow label={source.name} {lead} {rowId}>
        {#snippet control()}<Button variant="ghost" aria-label={`Connect ${source.name}`} onclick={() => connect(source, account)}>Connect</Button>{/snippet}
      </SettingsRow>
    {:else if lacksAccess(mac, source.right)}
      <SettingsRow label={source.name} description={macLine(mac)} {lead} {rowId}>
        {#snippet actions()}<span class="allow"><StoppedRowKey name={source.name} {...NO_ACCESS} onclick={() => connect(source, account)} /></span>{/snippet}
      </SettingsRow>
    {:else}
      <SettingsSwitchRow label={source.name} switchLabel={`Learn from ${source.name}${accounts.length > 1 ? `, ${mac.name}` : ""}`} {lead} {rowId}
        checked={source.learns(account)} save={on => changeSources(source.change(account.account_id, on))}>
        {#snippet description()}{macLine(mac)}{source.id === "imessage" && account.unreadable ? `. ${COULD_NOT_READ}` : ""} <SourceArchive source={source.archive} name={source.name} />{/snippet}
      </SettingsSwitchRow>
    {/if}
  {/each}
{/each}

<style>
  .allow { display:flex; margin:-10px calc(-1 * var(--space-4)) -10px 0; }
  @media (max-width:720px) { .allow { margin:0 0 -10px calc(-1 * var(--space-2)); } }
</style>
