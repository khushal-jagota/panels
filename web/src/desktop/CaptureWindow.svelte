<script lang="ts">
  import { onMount } from "svelte";
  import { QueryClient, setQueryClientContext } from "@tanstack/svelte-query";
  import type { CaptureNotice as Notice, CapturePanel, CapturePicture } from "../../../desktop/src/bridge";
  import CaptureNotice from "../components/capture/CaptureNotice.svelte";
  import PointPanel from "../components/capture/PointPanel.svelte";

  // A face can ask the home for its look. Here the look comes with the person, so this client asks nothing.
  setQueryClientContext(new QueryClient());
  const panel = (window as Window & { capturePanel?: CapturePanel }).capturePanel;
  let view = $state.raw<CapturePicture | Notice>();
  let error = $state("");
  onMount(() => {
    panel?.onChange(next => { view = next; });
    void panel?.read().then(first => { view ??= first; }).catch(() => { error = "Cannot open this window. Press Esc and try again."; void panel.ready(); });
  });
</script>

<svelte:window onkeydown={event => { if (error && event.key === "Escape") window.close(); }} />
{#if panel && view && view.kind !== "picture"}
  <CaptureNotice {view} {panel} />
{:else}
  <main>
    {#if panel && view?.kind === "picture"}
      <PointPanel src={view.png} from={view.from} people={view.workers} outside ready={() => panel.ready()} send={(worker, note, png) => panel.send({ worker, note, png })} close={() => window.close()} />
    {:else if error}
      <p role="alert">{error}</p>
    {/if}
  </main>
{/if}

<style>
  main { position:fixed; inset:0; display:grid; place-items:center; color:var(--tone-primary); font:var(--type-body)/1.45 var(--font-ui); }
</style>
