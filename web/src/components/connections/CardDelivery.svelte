<script lang="ts" module>
  /** What a closed line says while the answer has not reached the agent. */
  export function undeliveredWord(delivery: RequestDelivery | null): string | null {
    if (delivery?.status === "queued") return "Not delivered yet";
    if (delivery?.status === "refused") return "Not delivered";
    return delivery?.status === "uncertain" ? "Not confirmed" : null;
  }
</script>

<script lang="ts">
  import type { RequestDelivery } from "../../../../server/shared/conversationView";

  /* Whether the agent heard the answer of a card. Nothing shows while all is well. */
  let { delivery, readOnly = false, busy = false, onRetry }: { delivery: RequestDelivery | null; readOnly?: boolean; busy?: boolean; onRetry: () => void } = $props();
</script>

{#if delivery?.status === "queued"}<p class="note">Result queued for delivery.</p>
{:else if delivery?.status === "refused"}
  <div class="note failed"><span>Result delivery failed.</span>
    {#if !readOnly}<button class="cv-button cv-button--secondary cv-button--small" type="button" disabled={busy} onclick={onRetry}>{busy ? "Sending…" : "Retry delivery"}</button>{/if}
  </div>
{:else if delivery?.status === "uncertain"}<p class="note caution">Delivery is uncertain. Check the conversation before another attempt.</p>
{:else if delivery?.status === "canceled"}<p class="note">Result delivery canceled.</p>{/if}

<style>
  .note { margin:0 0 var(--cv-s1) var(--cv-s5); color:var(--cv-t3); font:var(--cv-weight-body) var(--cv-type-code)/var(--cv-leading-meta) var(--cv-font); }
  .failed { display:flex; flex-wrap:wrap; align-items:center; gap:var(--cv-s2); }
  .caution { color:var(--cv-caution); }
</style>
