<script lang="ts">
  import SourceArchive from "./SourceArchive.svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { IMESSAGE } from "../../../../server/shared/message_replies";
  import type { MemoryAccount } from "../../../../server/memory_sources/contracts";
  import { signInAgain } from "../../lib/connections/connect";
  import { summaryFallback, changeSources, connectSource, costOf, COULD_NOT_READ, failedItems, FIRST_OFFERED, OFFERED, signInWithoutKey, WHAT_IT_LEARNS } from "../../lib/memory/sources";
  import { queries } from "../../lib/queryCatalogue";
  import Button from "../Button.svelte";
  import ServiceIcon from "../connections/ServiceIcon.svelte";
  import StoppedRowKey from "../connections/StoppedRowKey.svelte";
  import SettingsRead from "../settings/SettingsRead.svelte";
  import SettingsRow from "../settings/SettingsRow.svelte";
  import SettingsSection from "../settings/SettingsSection.svelte";
  import SettingsSwitchRow from "../settings/SettingsSwitchRow.svelte";
  import ChannelsButton from "./ChannelsButton.svelte";
  import MacSources from "./MacSources.svelte";
  import NowLearns from "./NowLearns.svelte";
  import VoiceNote from "./VoiceNote.svelte";
  import OldChats from "./OldChats.svelte";
  import PublicLinks from "./PublicLinks.svelte";

  /* What self-improving staff learns from. The setup and the page show the same rows. */
  let { setup = false }: { /** A step of the setup has its own title, and shows the first services. */ setup?: boolean } = $props();
  const sources = createQuery(() => queries.memorySources());
  const connections = createQuery(() => queries.connections());
  const catalog = createQuery(() => queries.connectionCatalog());
  /* A query tells only about the parts that were read. With "&&", a list that comes first is never shown. */
  const ready = $derived([sources.data, catalog.data].every(data => data !== undefined));
  const accounts = $derived(sources.data?.accounts ?? []);
  const isMissing = (service: string) => !accounts.some(account => account.service === service);
  const shown = $derived(OFFERED.filter(service => catalog.data?.byId.has(service)));
  const first = $derived(shown.slice(0, FIRST_OFFERED));
  const others = $derived(shown.slice(FIRST_OFFERED));
  let more = $state(false);
  const memory = createQuery(() => queries.memory());
  const all = $derived(!setup || more);
  const nameOf = (service: string) => catalog.data?.byId.get(service)?.name ?? "";
  function again(account: MemoryAccount): void {
    const stopped = connections.data?.accounts.find(({ account_id }) => account_id === account.account_id);
    if (stopped) signInAgain(stopped);
  }
</script>

{#snippet nowLearns(accountId: string)}<NowLearns {accountId} {setup} slack={false} />{/snippet}
{#snippet nowCalendars(accountId: string)}<NowLearns {accountId} {setup} slack={false} calendar />{/snippet}
{#snippet nowContacts(accountId: string)}<NowLearns {accountId} {setup} contacts />{/snippet}
{#snippet nowChoose(accountId: string)}<NowLearns {accountId} {setup} slack />{/snippet}

{#snippet offered(service: typeof OFFERED[number])}
  <SettingsRow label={nameOf(service)} description={service === "googlecalendar" ? "Reads all calendars of the account. You can choose after you connect." : costOf(service) ?? undefined} rowId={`memory:connect:${service}`}>
    {#snippet lead()}<ServiceIcon {service} name={nameOf(service)} size={20} />{/snippet}
    {#snippet control()}<Button variant="ghost" aria-label={`Connect ${nameOf(service)}`} onclick={() => connectSource(service, nameOf(service), service === "slack" ? nowChoose : service === "googlecalendar" ? nowCalendars : nowLearns)}>Connect</Button>{/snippet}
  </SettingsRow>
{/snippet}

{#snippet rows()}
  <SettingsRead error={sources.error ?? catalog.error} hasData={ready}
    onRetry={() => Promise.all([sources.refetch(), catalog.refetch()])} loadingText="Loading your accounts…">
    {#each accounts.filter(account => account.service !== IMESSAGE) as account (account.account_id)}
      {#snippet lead()}<ServiceIcon service={account.service} name={account.service_name} size={20} />{/snippet}
      {#if account.state === "signed_out"}
        <SettingsRow label={account.service_name} description={account.name ?? ""} {lead} rowId={`memory:${account.account_id}`}>
          {#snippet actions()}<span class="again"><StoppedRowKey name={account.name ?? account.service_name} onclick={() => again(account)} /></span>{/snippet}
        </SettingsRow>
      {:else if account.needs_sign_in}
        <SettingsRow label={account.service_name} description={`${account.name ? `${account.name}. ` : ""}Connected with a key, so your staff cannot learn from it.`} {lead} rowId={`memory:${account.account_id}`}>
          {#snippet control()}<Button variant="ghost" onclick={() => signInWithoutKey(account, account.channels === null ? nowLearns : nowChoose)}>Sign in</Button>{/snippet}
        </SettingsRow>
      {:else}
        <SettingsSwitchRow label={account.service_name} switchLabel={`Learn from ${account.service_name}${account.name ? `, ${account.name}` : ""}`} {lead} rowId={`memory:${account.account_id}`}
          checked={account.learns} save={learns => changeSources({ account_id: account.account_id, learns })}>
          {#snippet description()}{@const about = [account.unreadable && COULD_NOT_READ, failedItems(account), summaryFallback(account), costOf(account.service)].filter(Boolean).join(" ")}{account.name ?? ""}{#if (account.channels !== null || account.service === "googlecalendar") && account.learns}{account.name ? ", " : ""}<ChannelsButton {account} />{/if}{#if about}{account.name || (account.channels !== null || account.service === "googlecalendar") ? ". " : ""}{about}{/if}{" "}<SourceArchive source={account.account_id} name={account.name ?? account.service_name} />{/snippet}
        </SettingsSwitchRow>
      {/if}
    {/each}
    {#each first.filter(isMissing) as service (service)}{@render offered(service)}{/each}
    <MacSources accounts={accounts.filter(account => account.service === IMESSAGE)} learns={{ imessage: nowLearns, contacts: nowContacts }} />
    {#if all}{#each others.filter(isMissing) as service (service)}{@render offered(service)}{/each}
      <PublicLinks links={sources.data?.links ?? []} />
    {:else}<button type="button" class="more" onclick={() => { more = true; }}>Show more</button>{/if}
  </SettingsRead>
{/snippet}

{#if setup}<div class="memory-card">{@render rows()}</div>
{:else}<SettingsSection title="Learn from these accounts" note={WHAT_IT_LEARNS}>{@render rows()}</SettingsSection>{/if}
{#if !setup && memory.data?.activity === "on"}<VoiceNote /><OldChats formats={memory.data.chat_exports} />{/if}

<style>
  .again { display:flex; margin:-10px calc(-1 * var(--space-4)) -10px 0; }
  .more { width:100%; min-height:46px; padding:0 var(--page-card-pad) 0 calc(var(--page-card-pad) + 24px + var(--space-4)); border:0; background:none; color:var(--tone-tertiary); font:var(--weight-small) var(--type-body) var(--font-ui); text-align:start; cursor:pointer; }
  .more:hover { color:var(--tone-strong); }
  .more:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:calc(-1 * var(--focus-width)); border-radius:var(--page-card-radius); }
  @media (max-width:720px) { .again { margin:0 0 -10px calc(-1 * var(--space-2)); } }
</style>
