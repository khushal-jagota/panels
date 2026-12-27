<script lang="ts">
  import { kept } from "../../lib/keptPage.svelte";
  // Usage, a Settings section: recorded tokens and cost on every machine, and each account's
  // limits. Svelte/query translation of T3 mobile UsageRouteScreen and runtime/state/usage.
  import { onMount, tick, untrack } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { shownReadError } from "../../lib/connectionSign";
  import SettingsPage from "./SettingsPage.svelte";
  import SettingsRead from "./SettingsRead.svelte";
  import UsageHeader from "../usage/UsageHeader.svelte";
  import UsageActions from "../usage/UsageActions.svelte";
  import RecordedUsage from "../usage/RecordedUsage.svelte";
  import UsageLedger from "../usage/UsageLedger.svelte";
  import type { UsageTab } from "../../lib/usageAddress";
  import { selfImprovingStaffIsShown } from "../../lib/memory/shown";
  import { queries } from "../../lib/queryCatalogue";
  import { openRecordedUsage, recordedUsagePath, refreshRecordedUsage, totalsToShow, type RecordedUsageRead, type UsageDays, type UsageSummaryInput } from "../../lib/conversation/recordedUsageWire";
  import { observedLine, refreshUsageAccounts } from "../../lib/usage/usageAccounts";
  import { makeWindow } from "../../lib/usage/usageFormat";
  let { tab = "limits" }: { tab?: UsageTab } = $props();
  const driversQuery = createQuery(() => queries.drivers());
  // Usage names, colours and stacking come from the driver list, so the usage body waits
  // for it. A failed list falls back to each key's own name and the neutral colour.
  const drivers = $derived(driversQuery.data?.drivers ?? (driversQuery.isError ? [] : undefined));
  const period = kept<UsageDays>("days", 1);
  const days = $derived(period.value);
  const newWindow = () => makeWindow(days, new Date(), days === 1 ? "hour" : "day");
  let windowSelection = $state.raw(untrack(newWindow));
  /** The server holds the totals of a window this long. An older window gives old totals. */
  const WINDOW_LASTS_MS = 5 * 60_000;
  let windowMadeAt = Date.now();
  const providerChoice = kept<string[] | null>("providers", null);
  const providerSelection = $derived(providerChoice.value);
  // Tokens and Cost show every machine's recorded usage, which the server merges. The page asks
  // for a window, and then follows it as each machine answers. `shown` alone holds the totals on
  // screen: they stay until an answer replaces them, or the person chooses another period.
  const recordedTab = $derived(tab === "tokens" || tab === "cost");
  const recorded = createQuery(() => ({ ...queries.recordedUsage(windowSelection), enabled: recordedTab }));
  let shown = $state.raw<RecordedUsageRead | null>(null);
  $effect.pre(() => {
    const read = recorded.data;
    if (read && recordedUsagePath(read.window) === recordedUsagePath(windowSelection))
      shown = totalsToShow(untrack(() => shown), read);
  });
  const summary = $derived(shown?.summary ?? null);
  const memory = createQuery(() => ({ ...queries.memoryTokens(), enabled: tab === "tokens" && $selfImprovingStaffIsShown === true }));
  const memoryTokens = $derived(memory.data?.tokens?.[({ 1: "day", 7: "week", 30: "month", 90: "quarter" } as const)[days]] ?? null);
  const machines = $derived(recorded.data?.machines ?? []);
  const home = $derived(machines.find(machine => machine.is_home));
  /** The totals on screen are from before the newest answer. */
  const holdsOld = $derived(shown !== null && shown !== recorded.data);
  const homeFailure = $derived(holdsOld ? home?.reason ?? null : null);
  // Beside totals, the notices tell what those totals hold. With no totals yet, only the machines
  // that failed are named.
  const machineNotices = $derived((shown?.machines ?? machines).flatMap(machine =>
    machine.notice === null || (shown === null && machine.state === "reading") ? []
      : [{ ...machine, notice: holdsOld && machine.state === "reading" ? `${machine.name} is not in these totals.` : machine.notice }]));
  let asking = $state(false);
  let openProblem = $state.raw<unknown>(null);
  let asks = 0;
  /** Ask the server for a window, then follow it. Only the newest ask counts. */
  async function ask(call: (input: UsageSummaryInput) => Promise<unknown>, input: UsageSummaryInput) {
    const turn = ++asks;
    asking = true;
    try {
      await call(input);
      if (turn !== asks) return;
      windowSelection = input;
      await tick();
      await recorded.refetch();
    } catch (problem) {
      if (turn === asks) throw problem;
    } finally { if (turn === asks) asking = false; }
  }
  function setWindow(): void { windowSelection = newWindow(); windowMadeAt = Date.now(); }
  async function openWindow(): Promise<void> {
    openProblem = null;
    try { await ask(openRecordedUsage, windowSelection); } catch (problem) { openProblem = problem; }
  }
  $effect(() => {
    if (!recordedTab) return;
    untrack(() => {
      if (Date.now() - windowMadeAt >= WINDOW_LASTS_MS) setWindow();
      void openWindow();
    });
  });
  $effect(() => { void tab; refreshError = null; });
  const unavailable = $derived(summary || asking || machines.length ? null
    : openProblem ?? recorded.error ?? new Error("The server has no totals for this period."));
  // Limits belong to provider accounts, not machines: the server reads them by account.
  const limits = createQuery(() => ({ ...queries.usageAccounts(), enabled: tab === "limits" }));
  const providerKeys = $derived([...new Set(summary?.sources.map(source => source.fingerprint.provider) ?? [])]);
  const selectedProviders = $derived(providerSelection === null ? providerKeys : providerKeys.filter(provider => providerSelection?.includes(provider)));
  let refreshing = $state(false);
  let refreshError = $state<string | null>(null);
  let now = $state(Date.now());
  function selectWindow(value: UsageDays) {
    period.value = value;
    shown = null;
    refreshError = null;
    setWindow();
    void openWindow();
  }
  async function refresh() {
    refreshError = null;
    const from = tab;
    try {
      if (tab === "limits") {
        if (refreshing) return;
        refreshing = true;
        try {
          await refreshUsageAccounts();
          await limits.refetch();
        } finally { refreshing = false; }
      } else {
        await ask(refreshRecordedUsage, newWindow());
        windowMadeAt = Date.now();
      }
      now = Date.now();
    } catch (problem) {
      if (tab === from) refreshError = problem instanceof Error ? problem.message : "Usage could not refresh.";
    }
  }
  onMount(() => { const timer = setInterval(() => now = Date.now(), 60_000); return () => clearInterval(timer); });
</script>
<SettingsPage title="Usage">
  {#snippet actions()}
    <UsageActions {tab} {providerKeys} {selectedProviders} busy={tab === "limits" ? refreshing || limits.data?.refresh.running === true : asking || home?.checking === true} {drivers}
      onProviders={value => providerChoice.value = value} onRefresh={() => void refresh()} />
  {/snippet}
  {#snippet sub()}<UsageHeader {tab} {days} onDays={selectWindow} />{/snippet}
<section class="usage-settings" data-screen="usage">
    {#if refreshError}<p class="error" role="alert">{refreshError}</p>{/if}
    {#if tab === "limits"}
      <SettingsRead error={limits.error} hasData={drivers !== undefined && limits.data !== undefined} onRetry={() => limits.refetch()} loadingText="Reading subscription limits…"
        failure={limits.data ? "Could not read limits. Showing the last figures." : "Could not read limits."}>
        {#if drivers !== undefined && limits.data}
          <p class="observed" aria-live="polite" title={limits.data.observed_at && !limits.data.refresh.running ? new Date(limits.data.observed_at).toLocaleString() : undefined}>{observedLine(limits.data, now)}</p>
          <UsageLedger accounts={limits.data.accounts} {drivers} {now} />
        {/if}
      </SettingsRead>
    {:else}
      {#if homeFailure}<p class="error" role="alert">Usage could not refresh. {homeFailure}</p>{/if}
      {#each machineNotices as machine (machine.machine_id)}
        {#if machine.state === "reading"}<p class="observed" aria-live="polite">{machine.notice}</p>
        {:else}<p class="error" role="alert">{machine.notice}</p>{/if}
      {/each}
      <SettingsRead error={unavailable} hasData={drivers !== undefined && (summary !== null || (!asking && machines.length > 0 && !machines.some(machine => machine.state === "reading")))}
        onRetry={openWindow} loadingText="Reading the usage of each machine. A first read can take several minutes." failure="Usage unavailable">
        {#if summary && drivers !== undefined}<RecordedUsage {summary} input={shown?.window ?? windowSelection} providers={selectedProviders} metric={tab} {drivers} {memoryTokens} />{/if}
      </SettingsRead>
    {/if}
</section>
</SettingsPage>
<style>
  .observed { margin:0 0 var(--space-3); color:var(--tone-tertiary); font-size:var(--type-small); font-variant-numeric:tabular-nums; }
  .observed:empty { margin:0; }
  .error { color:var(--accent-error); font-size:var(--type-body); }
</style>
