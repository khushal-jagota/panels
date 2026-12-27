<script lang="ts">
  /** The mark of the provider that an agent runs on, at the size of a face. */
  import { createQuery } from "@tanstack/svelte-query";
  import { backendMark } from "../lib/drivers/presentation";
  import { queries } from "../lib/queryCatalogue";
  import { queryClient } from "../lib/queryClient";
  import BackendMark from "./conversation/BackendMark.svelte";

  let { backend, size = 16, room = size }: { backend: string; size?: number; room?: number } = $props();
  const drivers = createQuery(() => queries.drivers(), () => queryClient);
</script>

<span class="agent-mark" style:--agent-mark={`${size}px`} style:width={`${room}px`} style:height={`${room}px`}><BackendMark mark={backendMark(backend, drivers.data?.drivers)} /></span>

<style>
  .agent-mark { display:inline-grid; flex:none; place-items:center; }
  .agent-mark :global(.model-picker-mark) { width:var(--agent-mark); height:var(--agent-mark); margin:0; }
  .agent-mark :global(.initials) { font-size:calc(var(--agent-mark) * .5); }
</style>
