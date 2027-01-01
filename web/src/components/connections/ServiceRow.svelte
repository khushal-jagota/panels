<script lang="ts">
  import { message_service } from "../../../../server/shared/message_replies";
  import type { AccountNotice, OldCopyView } from "../../../../server/connections/found_contracts";
  import type { ConnectionAccount } from "../../../../server/shared/connections";
  import { connectService, PERMISSION_LABEL, signInAgain } from "../../lib/connections/connect";
  import { ALLOW_AGAIN, openMac, stoppedMac } from "../../lib/connections/allowAgain";
  import { lacksAccess, macLine, NO_ACCESS } from "../../lib/connections/mac";
  import { oldCopyIsOn } from "../../lib/connections/oldCopies";
  import Button from "../Button.svelte";
  import AccountPermissions from "./AccountPermissions.svelte";
  import ExpandingRow from "./ExpandingRow.svelte";
  import OldCopy from "./OldCopy.svelte";
  import ServiceIcon from "./ServiceIcon.svelte";
  import StoppedRowKey from "./StoppedRowKey.svelte";

  /* One connected service. With two or more accounts, each account is a row of its own inside. */
  let { accounts, flash = false, accountNotice = null, oldCopy, onoldcopy = () => {} }: {
    accounts: readonly ConnectionAccount[];
    flash?: boolean;
    accountNotice?: AccountNotice | null;
    oldCopy?: OldCopyView;
    onoldcopy?: (on: boolean) => void;
  } = $props();
  const first = $derived(accounts[0]!);
  const lost = $derived(message_service(first.service) ? { state: "Link lost", action: "Reconnect" } : {});
  const many = $derived(accounts.length > 1);
  const stopped = $derived(accounts.find(account => account.state === "signed_out"));
  const renamed = $derived(stopped ? undefined : accounts.find(account => stoppedMac(account.mac)));
  const locked = $derived(stopped ? undefined : accounts.find(account => lacksAccess(account.mac, "disk")));
  const unavailable = $derived(accounts.filter(account => account.unavailable).length);
  const meta = $derived(unavailable ? (many ? `${unavailable} unavailable` : "Unavailable now")
    : many ? `${accounts.length} accounts` : stopped ? "" : first.mac ? macLine(first.mac) : first.name ?? "");
  const added = $derived(first.service.startsWith("mcp:"));
  const accountName = (account: ConnectionAccount) => account.name ?? `Account ${accounts.indexOf(account) + 1}`;
</script>

{#snippet again(account: ConnectionAccount, name: string)}<StoppedRowKey {name} state={stoppedMac(account.mac)!.state} action={ALLOW_AGAIN.action} onclick={() => openMac(account)} />{/snippet}
{#snippet old()}<OldCopy service={first.service} copy={oldCopy} account={accountNotice} onswitched={onoldcopy} />{/snippet}
{#snippet add()}{#if !added}<Button onclick={() => connectService({ service: first.service, name: first.service_name })}>Add account</Button>{/if}{/snippet}

<div class="service">
  <ExpandingRow rowId={first.service} name={first.service_name} {meta} {flash}>
    {#snippet icon()}<ServiceIcon service={first.service} name={first.service_name} />{/snippet}
    {#snippet end()}{#if stopped}<span class="service-key" class:many><StoppedRowKey {...lost} name={first.service_name} onclick={() => signInAgain(stopped)} /></span>{:else if renamed}<span class="service-key" class:many>{@render again(renamed, first.service_name)}</span>{:else if locked}<span class="service-key" class:many><StoppedRowKey {...NO_ACCESS} name={first.service_name} onclick={() => signInAgain(locked)} /></span>{/if}{/snippet}
    {#snippet notice()}
      {#if !stopped && oldCopy && oldCopyIsOn(oldCopy)}<span class="old-copy-notice">Old copy on</span>
      {:else if !stopped && accountNotice}<span class="account-notice">Also in your {accountNotice.account} account</span>{/if}
    {/snippet}
    {#if many}
      <div class="accounts">
        {#each accounts as account (account.account_id)}
          <ExpandingRow inside rowId={account.account_id} name={accountName(account)} meta={account.state === "signed_out" ? "" : account.unavailable ? "Unavailable now" : account.mac ? macLine(account.mac) : PERMISSION_LABEL[account.permission]}>
            {#snippet end()}{#if account.state === "signed_out"}<StoppedRowKey {...lost} name={accountName(account)} onclick={() => signInAgain(account)} />{:else if stoppedMac(account.mac)}{@render again(account, accountName(account))}{:else if lacksAccess(account.mac, "disk")}<StoppedRowKey {...NO_ACCESS} name={accountName(account)} onclick={() => signInAgain(account)} />{/if}{/snippet}
            <AccountPermissions {account} />
          </ExpandingRow>
        {/each}
      </div>
      {@render old()}
      <div class="service-foot">{@render add()}</div>
    {:else}
      <AccountPermissions account={first} start={add} {old} />
    {/if}
  </ExpandingRow>
</div>

<style>
  .accounts { margin:0 -10px; }
  .service-foot { margin-top:var(--space-3); }
  .service-key { display:flex; }
  .old-copy-notice { flex:none; font-size:var(--type-small); color:var(--cv-caution); white-space:nowrap; }
  .account-notice { font-size:var(--type-small); color:var(--tone-tertiary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0; }
  /* The open card shows the key on the account that needs it. */
  :global(.expanding.open > .head > .service-key.many) { display:none; }
</style>
