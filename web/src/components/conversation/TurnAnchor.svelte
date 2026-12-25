<script lang="ts">
  import { formatDuration, workedSentence } from "../../lib/conversation/transcript";
  import { elapsedTurnTime } from "../../lib/conversation/elapsedTime.svelte";
  import SystemLine from "./SystemLine.svelte";

  let { label = "Working", active = false, focus = false, durationSeconds = null, workingSinceUnixMilliseconds = null, activityUncertain = false }: {
    /** What runs, with its clock. */
    label?: string;
    focus?: boolean;
    active?: boolean;
    durationSeconds?: number | null;
    workingSinceUnixMilliseconds?: number | null;
    activityUncertain?: boolean;
  } = $props();
  const elapsed = elapsedTurnTime(() => workingSinceUnixMilliseconds);
  const working = $derived(active || workingSinceUnixMilliseconds !== null);
</script>

<div class="c2-turn" data-conversation-turn data-conversation-turn-settled={working ? "false" : "true"}>
  <SystemLine align={focus && !working ? "center" : "start"} mark={working ? "spinner" : focus ? null : "check"} turning={!activityUncertain} data-conversation-turn-settled-head="">
    <span data-conversation-turn-label>{working ? elapsed.seconds === null ? label : `${label} for ${formatDuration(elapsed.seconds)}` : workedSentence(durationSeconds)}</span>
  </SystemLine>
</div>

<style>
  .c2-turn { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; max-width: 100%; }
</style>
