<script lang="ts">
  import { shownConnection } from "../../lib/connectionSign";
  import { confirmationMissing, type SentMessage } from "../../lib/conversation/sentMessages/fate";
  import { messageUploads } from "../../lib/conversation/sentMessages/parts";

  let { message, uncertain = false, again, busy, review = false }: {
    message?: SentMessage | null;
    uncertain?: boolean;
    again?: () => void;
    busy: boolean;
    review?: boolean;
  } = $props();

  const unknown = $derived(uncertain || (message && confirmationMissing(message)));
  const waiting = $derived(message?.fate.kind === "waiting" && !message.fate.paused);
  let longUpload = $state(false);
  $effect(() => {
    longUpload = false;
    if (!waiting || !message || !messageUploads(message).length) return;
    const timer = setTimeout(() => longUpload = true, Math.max(0, message.sentAtUnixMilliseconds + 3000 - Date.now()));
    return () => clearTimeout(timer);
  });
  const note = $derived(unknown ? "Not confirmed · It may have arrived" :
    waiting ? ($shownConnection === "offline" ? "Goes when you’re back online" :
      $shownConnection === "unreachable" ? "Goes when it’s back" : longUpload ? "Sending…" : null) : null);
</script>

{#if note}
  <div class="state" class:review role="status" data-message-state={unknown ? "uncertain" : "waiting"}>
    {note}
    {#if unknown && again}
      <button type="button" disabled={busy} onclick={again}>Send again</button>
    {/if}
  </div>
{/if}

<style>
  .state { margin-block-start: 6px; font-size: 12px; color: var(--cv-system-ink, var(--text-muted)); text-align: end; }
  .review { margin: 0; color: var(--text-muted); text-align: start; }
  button { border: 0; background: none; font: inherit; color: var(--cv-accent, var(--text-default)); cursor: pointer; }
</style>
