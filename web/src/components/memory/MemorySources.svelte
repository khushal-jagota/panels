<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import type { MemoryAccount } from "../../../../server/memory_sources/contracts";
  import { signInAgain } from "../../lib/connections/connect";
  import { changeSources, connectSource, costOf, COULD_NOT_READ, FIRST_OFFERED, OFFERED, signInWithoutKey, WHAT_IT_LEARNS } from "../../lib/memory/sources";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import ServiceIcon from "../connections/ServiceIcon.svelte";
  import SignInAgainKey from "../connections/SignInAgainKey.svelte";
  import SettingsRead from "../settings/SettingsRead.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";
  import SettingsSection from "../settings/SettingsSection.svelte";
  import SettingsSwitchRow from "../settings/SettingsSwitchRow.svelte";
  import ChannelsButton from "./ChannelsButton.svelte";
  import NowLearns from "./NowLearns.svelte";
  import PublicLinks from "./PublicLinks.svelte";

  /* What self-improving staff learns from. The setup and the page show the same rows. */
  let { setup = false }: { /** A step of the setup has its own title, and shows the first services. */ setup?: boolean } = $props();
  const sources = createQuery(() => queries.memorySources());
  const connections = createQuery(() => queries.connections());
  const catalog = createQuery(() => queries.connectionCatalog());
  const accounts = $derived(sources.data?.accounts ?? []);
  const missing = $derived(OFFERED.filter(service => !accounts.some(account => account.service === service)));
  let more = $state(false);
  const all = $derived(!setup || more);
  const nameOf = (service: string) => catalog.data?.byId.get(service)?.name ?? "";
  function again(account: MemoryAccount): void {
    const stopped = connections.data?.accounts.find(({ account_id }) => account_id === account.account_id);
    if (stopped) signInAgain(stopped);
  }
</script>

{#snippet nowLearns(accountId: string)}<NowLearns {accountId} {setup} slack={false} />{/snippet}
{#snippet nowChoose(accountId: string)}<NowLearns {accountId} {setup} slack />{/snippet}

{#snippet rows()}
  <SettingsRead error={sources.error ?? catalog.error} hasData={sources.data !== undefined && catalog.data !== undefined}
    onRetry={() => Promise.all([sources.refetch(), catalog.refetch()])} loadingText="Loading your accounts…">
    {#each accounts as account (account.account_id)}
      {#snippet lead()}<ServiceIcon service={account.service} name={account.service_name} size={20} />{/snippet}
      {#if account.state === "signed_out"}
        <SettingsRow label={account.service_name} description={account.name ?? ""} {lead} rowId={`memory:${account.account_id}`}>
          {#snippet actions()}<span class="again"><SignInAgainKey name={account.name ?? account.service_name} onclick={() => again(account)} /></span>{/snippet}
        </SettingsRow>
      {:else if account.needs_sign_in}
        <SettingsRow label={account.service_name} description={`${account.name ? `${account.name}. ` : ""}Connected with a key, so your staff cannot learn from it.`} {lead} rowId={`memory:${account.account_id}`}>
          {#snippet control()}<Button variant="ghost" onclick={() => signInWithoutKey(account, account.channels === null ? nowLearns : nowChoose)}>Sign in</Button>{/snippet}
        </SettingsRow>
      {:else}
        <SettingsSwitchRow label={account.service_name} switchLabel={`Learn from ${account.service_name}${account.name ? `, ${account.name}` : ""}`} {lead} rowId={`memory:${account.account_id}`}
          checked={account.learns} save={learns => changeSources({ account_id: account.account_id, learns })}>
          {#snippet description()}{@const about = [account.unreadable && COULD_NOT_READ, costOf(account.service)].filter(Boolean).join(" ")}{account.name ?? ""}{#if account.channels !== null && account.learns}{account.name ? ", " : ""}<ChannelsButton {account} />{/if}{#if about}{account.name || account.channels !== null ? ". " : ""}{about}{/if}{/snippet}
        </SettingsSwitchRow>
      {/if}
    {/each}
    {#each all ? missing : missing.slice(0, FIRST_OFFERED) as service (service)}
      <SettingsRow label={nameOf(service)} description={costOf(service) ?? undefined} rowId={`memory:connect:${service}`}>
        {#snippet lead()}<ServiceIcon {service} name={nameOf(service)} size={20} />{/snippet}
        {#snippet control()}<Button variant="ghost" aria-label={`Connect ${nameOf(service)}`} onclick={() => connectSource(service, nameOf(service), service === "slack" ? nowChoose : nowLearns)}>Connect</Button>{/snippet}
      </SettingsRow>
    {/each}
    {#if all}<PublicLinks links={sources.data?.links ?? []} />
    {:else}<button type="button" class="more" onclick={() => { more = true; }}>Show more</button>{/if}
  </SettingsRead>
{/snippet}

{#if setup}<div class="memory-card">{@render rows()}</div>
{:else}<SettingsSection title="Learn from these accounts" note={WHAT_IT_LEARNS}>{@render rows()}</SettingsSection>{/if}

<style>
  .again { display:flex; margin:-10px calc(-1 * var(--space-4)) -10px 0; }
  .more { width:100%; min-height:46px; padding:0 var(--page-card-pad) 0 calc(var(--page-card-pad) + 24px + var(--space-4)); border:0; background:none; color:var(--tone-tertiary); font:var(--weight-small) var(--type-body) var(--font-ui); text-align:start; cursor:pointer; }
  .more:hover { color:var(--tone-strong); }
  .more:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:calc(-1 * var(--focus-width)); border-radius:var(--page-card-radius); }
  @media (max-width:720px) { .again { margin:0 0 -10px calc(-1 * var(--space-2)); } }
</style>
