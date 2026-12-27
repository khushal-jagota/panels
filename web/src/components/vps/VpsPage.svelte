<script lang="ts">
  import { kept } from "../../lib/keptPage.svelte";
  import { onMount, type Snippet } from 'svelte';
  import type { InstrumentId, MetricsController, VpsMetricsState, WindowId, WorkloadRow } from '../../lib/vpsMetrics/contracts';
  import { createMetricsController } from '../../lib/vpsMetrics/controller';
  import { metricsConfig } from '../../lib/vpsMetrics/config';
  import { freshness, instruments, machineDescription, processRows, serviceRows } from '../../lib/vpsMetrics/presentation';
  import SegmentedControl from '../SegmentedControl.svelte';
  import VpsInstrument from './VpsInstrument.svelte';
  import VpsWorkloadRows from './VpsWorkloadRows.svelte';
  import VpsSkeleton from './VpsSkeleton.svelte';
  import SettingsReadFailure from '../settings/SettingsReadFailure.svelte';
  import SettingsSection from '../settings/SettingsSection.svelte';
  import './vps.css';

  /* The machine's diagnostics. `frame` places them on a page: it gets the freshness status
     with the window control, for the page's title row, the machine's own line for under the
     title, and the body. */
  let { visible = true, frame }: { visible?: boolean; frame: Snippet<[Snippet, Snippet, Snippet]> } = $props();
  let metricsState = $state.raw<VpsMetricsState | null>(null);
  let controller = $state.raw<MetricsController | null>(null);
  let browserVisible = $state(true);
  let services = $state.raw<WorkloadRow[]>([]), processes = $state.raw<WorkloadRow[]>([]);
  let sample = $derived(metricsState?.latest?.sample ?? null);
  let loading = $derived(metricsState === null || metricsState.loading);
  let current = $derived(freshness(metricsState?.latest ?? null, metricsState?.now ?? Date.now() / 1000, metricsState?.failed ?? false));
  /** The first read failed and nothing is on screen yet. A later failure keeps the last figures. */
  let unread = $derived(!loading && metricsState?.latest === null && metricsState.failed);
  let cards = $derived(sample ? instruments(sample) : []);
  const placeholders: { id: InstrumentId; title: string }[] = [
    { id: 'cpu', title: 'CPU' }, { id: 'memory', title: 'Memory' }, { id: 'load', title: 'Load' },
    { id: 'io', title: 'Disk I/O' }, { id: 'network', title: 'Network' }, { id: 'disk', title: 'Disk' }
  ];
  const windows = Object.entries(metricsConfig.windows).map(([value, window]) => ({ value, label: window.label }));
  const selectedWindow = kept<string | null>('window', '5m');
  $effect(() => { if (controller && selectedWindow.value && selectedWindow.value !== metricsState?.window) controller.setWindow(selectedWindow.value as WindowId); });
  $effect(() => { controller?.setVisible(visible && browserVisible); });
  onMount(() => {
    const runtime = createMetricsController();
    const unsubscribe = runtime.subscribe(next => {
      if (next.latest?.sample !== metricsState?.latest?.sample && next.latest?.sample) services = serviceRows(next.latest.sample, services.map(row => row.id));
      if (next.processes !== metricsState?.processes && next.processes) processes = processRows(next.processes.processes, next.latest?.sample?.core_count ?? 0, processes.map(row => row.id));
      metricsState = next;
    });
    const syncVisibility = () => { browserVisible = document.visibilityState !== 'hidden'; };
    syncVisibility();
    document.addEventListener('visibilitychange', syncVisibility);
    controller = runtime;
    return () => { unsubscribe(); runtime.destroy(); document.removeEventListener('visibilitychange', syncVisibility); };
  });
</script>

{#snippet controls()}
  <div class="vps-controls">
    <p class="asof" data-current={loading ? undefined : !current.stale} role="status" aria-live="polite">
      {#if loading}<VpsSkeleton />{:else}<span class="asof-mark" aria-hidden="true"></span><span>{current.label}</span>{/if}
    </p>
    <SegmentedControl name="vps-window" label="Window" options={windows} bind:value={selectedWindow.value} optionAttributes={option => ({ 'data-vps-window': option.value ?? undefined })} />
  </div>
{/snippet}

{#snippet machine()}<span class="vps-machine">{#if loading}<VpsSkeleton shape="detail" />{:else if sample}{machineDescription(sample)}{/if}</span>{/snippet}

{#snippet body()}
  {#if unread}
    <SettingsSection first><SettingsReadFailure title="Could not read this page." error={{ message: metricsState?.latestError }} onRetry={() => controller?.retry()} /></SettingsSection>
  {:else}
  <div class="vps-container">
    <div class="screen" data-screen="vps" data-current={loading ? undefined : !current.stale} aria-busy={loading}>
      {#if loading}<p class="vps-accessible" role="status">Reading the machine</p>{/if}
      <div class="instruments">
        {#each placeholders as placeholder (placeholder.id)}
          <VpsInstrument {...placeholder} {loading} instrument={cards.find(card => card.id === placeholder.id)} trend={metricsState?.history[placeholder.id]} />
        {/each}
      </div>
      <VpsWorkloadRows kind="services" rows={services} {loading} unavailable={!loading && !sample ? metricsState?.latest?.collection.reason || 'Services unavailable' : null} />
      <VpsWorkloadRows kind="processes" rows={processes} loading={loading || !!sample && !metricsState?.processes && !metricsState?.processError} unavailable={metricsState?.processes?.availability === 'unavailable' ? metricsState.processes.reason || 'Processes unavailable' : metricsState?.processError && !metricsState.processes ? metricsState.processError : !loading && !sample ? 'Processes unavailable' : null} />
    </div>
  </div>
  {/if}
{/snippet}

{@render frame(controls, machine, body)}
