<script lang="ts">
  import { onMount } from "svelte";
  import type { CapturePanel } from "../../../desktop/src/bridge";
  import { QueryClient, setQueryClientContext } from "@tanstack/svelte-query";
  import PointPanel from "../components/capture/PointPanel.svelte";

  // A face can ask the home for its look. Here the look comes with the person, so this client asks nothing.
  setQueryClientContext(new QueryClient());
  const panel = (window as Window & { capturePanel?: CapturePanel }).capturePanel;
  let capture = $state.raw<Awaited<ReturnType<CapturePanel["read"]>>>();
  let error = $state("");
  onMount(() => {
    void panel?.read().then(data => { capture = data; }).catch(() => { error = "Cannot open this window. Press Esc and try again."; });
  });
</script>

<svelte:window onkeydown={event => { if (error && event.key === "Escape") window.close(); }} />
<main>
  {#if capture && panel}
    <PointPanel src={capture.png} people={capture.workers} outside send={(worker, note, png) => panel.send({ worker, note, png })} close={() => window.close()} />
  {:else if error}
    <p role="alert">{error}</p>
  {/if}
</main>

<style>
  main { position:fixed; inset:0; display:grid; place-items:center; color:var(--tone-primary); font:var(--type-body)/1.45 var(--font-ui); }
</style>
