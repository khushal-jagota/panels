<script lang="ts">
  import SourceArchive from "../memory/SourceArchive.svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import type { ConnectionAccount } from "../../../../server/shared/connections";
  import { summaryFallback, changeSources, costOf, MAC_SOURCES } from "../../lib/memory/sources";
  import { lacksAccess } from "../../lib/connections/mac";
  import { queries } from "../../lib/queryCatalogue";
  import ChannelsButton from "../memory/ChannelsButton.svelte";
  import SettingsSwitchRow from "../settings/SettingsSwitchRow.svelte";

  /* The switch of the memory for one account. The page of self-improving staff has the same one. */
  let { account }: { account: ConnectionAccount } = $props();
  const memory = createQuery(() => queries.memory());
  const sources = createQuery(() => queries.memorySources());
  const source = $derived(memory.data?.choices ? sources.data?.accounts.find(({ account_id }) => account_id === account.account_id) : undefined);
  const about = $derived(source?.needs_sign_in ? "It cannot, because the account is connected with a key."
    : `${memory.data?.choices?.enabled ? "Self-improving staff only reads it." : "Reads nothing now, because self-improving staff is off."} All your agents can use what it learns.`);
</script>

{#if source?.mac}
  <div class="learn">
    {#each MAC_SOURCES as part (part.id)}
      <SettingsSwitchRow label={`Learn from ${part.name}`} rowId={`learn:${part.id}:${account.account_id}`} checked={part.learns(source)}
        save={learns => changeSources(part.change(account.account_id, learns))}>
        {#snippet description()}{lacksAccess(source.mac, part.right) ? "No access. Allow it in Mac permissions." : about}{" "}<SourceArchive source={part.archive} name={part.name} />{/snippet}
      </SettingsSwitchRow>
    {/each}
  </div>
{:else if source}
  <div class="learn">
    <SettingsSwitchRow label="Learn from this account" rowId={`learn:${account.account_id}`} checked={source.learns}
      save={learns => changeSources({ account_id: account.account_id, learns })}>
      {#snippet description()}{[about, summaryFallback(source), costOf(account.service), "The permissions above do not change this."].filter(Boolean).join(" ")}{#if (source.channels !== null || source.service === "googlecalendar") && source.learns && source.state === "active"}{" "}<ChannelsButton account={source} />{/if}{" "}<SourceArchive source={account.account_id} name={account.name ?? account.service_name} />{/snippet}
    </SettingsSwitchRow>
  </div>
{/if}

<style>
  .learn { margin:var(--space-2) calc(-1 * var(--page-card-pad)) 0; }
</style>
