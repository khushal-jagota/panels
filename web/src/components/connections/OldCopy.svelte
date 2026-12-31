<script lang="ts">
  import type { AccountNotice, OldCopyView } from "../../../../server/connections/found_contracts";
  import { oldCopyWords, switchOldCopies } from "../../lib/connections/oldCopies";
  import SettingsSwitchRow from "../settings/SettingsSwitchRow.svelte";

  /* The same service in the files of agent programs. The switch counts only for the staff. */
  let { service, copy, account, onswitched }: {
    service: string;
    copy?: OldCopyView;
    account?: AccountNotice | null;
    onswitched: (on: boolean) => void;
  } = $props();
  const words = $derived(copy && oldCopyWords(copy));

  async function save(on: boolean): Promise<void> {
    await switchOldCopies(service, on);
    onswitched(on);
  }
</script>

{#if words?.label || words?.stays || account}
  <div class="old">
    {#if copy && words?.label}<SettingsSwitchRow label={words.label} description={words.description} rowId={`old-copy:${service}`} checked={copy.on} {save} />{/if}
    {#each words?.notes ?? [] as note}<p>{note}</p>{/each}
    {#if account}<p>Agents on {account.program} also have the one from your {account.account} account. It does not follow these permissions.</p>{/if}
    {#if words?.stays}<p class="caution">{words.stays}</p>{/if}
  </div>
{/if}

<style>
  .old { --page-card-pad:var(--space-3); margin-top:var(--space-3); border-radius:var(--radius-md); background:var(--surface-recessed); }
  p { margin:0; padding:0 var(--space-3) var(--space-3); font-size:var(--type-small); color:var(--tone-tertiary); }
  p:first-child { padding-top:var(--space-3); }
  .caution { color:var(--cv-caution); }
</style>
