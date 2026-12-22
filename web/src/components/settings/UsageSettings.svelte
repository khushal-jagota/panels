<script lang="ts">
  // Usage, a Settings section: recorded tokens and cost on every machine, and each account's
  // limits. Svelte/query translation of T3 mobile UsageRouteScreen and runtime/state/usage.
  import { onMount } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { shownReadError } from "../../lib/connectionSign";
  import SkeletonRegion from "../SkeletonRegion.svelte";
  import SettingsPage from "./SettingsPage.svelte";
  import UsageHeader from "../usage/UsageHeader.svelte";
  import UsageActions from "../usage/UsageActions.svelte";
  import RecordedUsage from "../usage/RecordedUsage.svelte";
  import UsageLedger from "../usage/UsageLedger.svelte";
  import type { UsageTab } from "../../lib/usageAddress";
  import { queries } from "../../lib/queryCatalogue";
  import { recordedUsagePath, refreshRecordedUsage, type UsageDays, type UsageSummaryInput } from "../../lib/conversation/recordedUsageWire";
  import { observedLine, refreshUsageAccounts } from "../../lib/usage/usageAccounts";
  import { makeWindow } from "../../lib/usage/usageFormat";
  let { tab = "limits" }: { tab?: UsageTab } = $props();
  const driversQuery = createQuery(() => queries.drivers());
  // Usage names, colours and stacking come from the driver list, so the usage body waits
  // for it. A failed list falls back to each key's own name and the neutral colour.
  const drivers = $derived(driversQuery.data?.drivers ?? (driversQuery.isError ? [] : undefined));
  let days = $state<UsageDays>(1);
  let windowSelection = $state(makeWindow(1, new Date(), "hour"));
  let providerSelection = $state<string[] | null>(null);
  // Tokens and Cost show every machine's recorded usage, which the server merges. The page opens a
  // window, and then follows it as each machine answers.
  const recordedTab = $derived(tab === "tokens" || tab === "cost");
  const opened = createQuery(() => ({ ...queries.openedRecordedUsage(windowSelection), enabled: recordedTab }));
  const recorded = createQuery(() => ({ ...queries.recordedUsage(windowSelection), enabled: recordedTab && opened.isSuccess }));
  const summary = $derived(recorded.data?.summary ?? null);
  const machines = $derived(recorded.data?.machines ?? []);
  const recordedError = $derived(shownReadError(opened.error ?? recorded.error, recorded.data !== undefined));
  const unheld = $derived(recorded.data?.held === false);
  // A machine that still reads is named only beside totals that leave it out.
  const machineNotices = $derived(machines.filter(machine => machine.notice !== null && (summary !== null || machine.state !== "reading")));
  // Refresh on "24 hours" makes a new window. The old totals stay until the home answers in it.
  let incoming = $state<UsageSummaryInput | null>(null);
  const incomingRead = createQuery(() => ({ ...queries.recordedUsage(incoming ?? windowSelection), enabled: incoming !== null }));
  $effect(() => {
    if (incoming === null) return;
    const home = incomingRead.data?.machines.find(machine => machine.is_home);
    if (shownReadError(incomingRead.error, true) || incomingRead.data?.held === false) refreshError = "Usage could not refresh.";
    else if (home === undefined || home.checking) return;
    else if (home.state === "included") windowSelection = incoming;
    else refreshError = "Usage could not refresh.";
    incoming = null;
  });
  // Limits belong to provider accounts, not machines: the server reads them by account.
  const limits = createQuery(() => ({ ...queries.usageAccounts(), enabled: tab === "limits" }));
  const providerKeys = $derived([...new Set(summary?.sources.map(source => source.fingerprint.provider) ?? [])]);
  const selectedProviders = $derived(providerSelection === null ? providerKeys : providerKeys.filter(provider => providerSelection?.includes(provider)));
  let refreshing = $state(false);
  let refreshError = $state<string | null>(null);
  let now = $state(Date.now());
  function selectWindow(value: UsageDays) {
    days = value;
    incoming = null;
    windowSelection = makeWindow(value, new Date(), value === 1 ? "hour" : "day");
  }
  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    refreshError = null;
    try {
      if (tab === "limits") {
        // The one refresh. The ledger follows each account as its machines answer.
        await refreshUsageAccounts();
        await limits.refetch();
      } else {
        const nextWindow = makeWindow(days, new Date(), days === 1 ? "hour" : "day");
        await refreshRecordedUsage(nextWindow);
        if (recordedUsagePath(nextWindow) === recordedUsagePath(windowSelection)) await recorded.refetch();
        else incoming = nextWindow;
      }
      now = Date.now();
    } catch (problem) {
      refreshError = problem instanceof Error ? problem.message : "Usage could not refresh.";
    } finally { refreshing = false; }
  }
  onMount(() => { const timer = setInterval(() => now = Date.now(), 60_000); return () => clearInterval(timer); });
</script>
<SettingsPage title="Usage">
  {#snippet lineControls()}
    <UsageActions {tab} {providerKeys} {selectedProviders} busy={tab === "limits" ? refreshing || limits.data?.refresh.running === true : refreshing || incoming !== null || opened.isFetching || machines.some(machine => machine.is_home && machine.checking)} {drivers}
      onProviders={value => providerSelection = value} onRefresh={() => void refresh()} />
  {/snippet}
  {#snippet sub()}<UsageHeader {tab} {days} onDays={selectWindow} />{/snippet}
<section class="usage-settings" data-screen="usage">
    {#if refreshError}<p class="error" role="alert">{refreshError}</p>{/if}
    {#if tab === "limits"}
      {#if shownReadError(limits.error, limits.data !== undefined)}<p class="error" role="alert">Could not read limits. {limits.data ? "Showing the last figures." : ""}</p>{/if}
      <p class="observed" aria-live="polite" title={limits.data?.observed_at && !limits.data.refresh.running ? new Date(limits.data.observed_at).toLocaleString() : undefined}>{limits.data ? observedLine(limits.data, now) : ""}</p>
      <SkeletonRegion shape="rows" loading={drivers === undefined || (limits.isPending && !limits.error)} loadingText="Reading subscription limits…">
        {#if drivers !== undefined && limits.data}<UsageLedger accounts={limits.data.accounts} {drivers} {now} />{/if}
      </SkeletonRegion>
    {:else}
      {#if recordedError || unheld}<p class="error" role="alert">Usage unavailable{summary ? " · showing saved totals" : ""}</p>{/if}
      {#each machineNotices as machine (machine.machine_id)}
        {#if machine.state === "reading"}<p class="observed" aria-live="polite">{machine.notice}</p>
        {:else}<p class="error" role="alert">{machine.notice}</p>{/if}
      {/each}
      <SkeletonRegion shape="rows" loading={drivers === undefined || (!summary && !recordedError && (recorded.data === undefined || machines.some(machine => machine.state === "reading")))} loadingText="Scanning provider transcripts…">
        {#if summary && drivers !== undefined}<RecordedUsage {summary} input={windowSelection} providers={selectedProviders} metric={tab} {drivers} />{/if}
      </SkeletonRegion>
    {/if}
</section>
</SettingsPage>
<style>
  .observed { margin:0 0 var(--space-3); min-height:1.4em; color:var(--tone-tertiary); font-size:var(--type-small); font-variant-numeric:tabular-nums; }
  .error { color:var(--accent-error); font-size:var(--type-body); }
</style>
