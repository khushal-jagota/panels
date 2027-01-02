<script lang="ts">
  import type { Snippet } from "svelte";
  import type { RequestDelivery } from "../../../../server/shared/conversationView";
  import { visible } from "../../lib/conversation/connectionCard";
  import PermissionCard from "../PermissionCard.svelte";
  import CardDelivery from "./CardDelivery.svelte";

  let { icon, label, reason = null, alsoWaiting = [], settled = null, delivery = null, readOnly = false, busy = false, error = null,
    action, onDecline, onRetry = () => {}, start, children }: {
    icon: Snippet;
    label: string;

    /** The words of the agent. */
    reason?: string | null;
    /** The others that this answer is for. */
    alsoWaiting?: string[];
    /** What came of it. Null while the card waits. */
    settled?: string | null;
    delivery?: RequestDelivery | null;
    readOnly?: boolean;
    busy?: boolean;
    error?: string | null;
    /** The main button. Enter in a field presses it too. Null leaves it out. */
    action: { label: string; disabled?: boolean; press: () => void } | null;
    /** Left out where no agent waits for the answer. */
    onDecline?: () => void;
    onRetry?: () => void;
    /** Stands across from the buttons, such as help. */
    start?: Snippet;
    /** The fields of the card. */
    children?: Snippet;
  } = $props();

  const others = $derived.by(() => {
    const names = alsoWaiting;
    return names.length ? `${new Intl.ListFormat("en-US").format(names)} also ${names.length === 1 ? "waits" : "wait"} for this.` : null;
  });
</script>

{#snippet deliveryLine()}
  <CardDelivery {delivery} {readOnly} {busy} {onRetry} />
{/snippet}

<PermissionCard linked title={visible(label)} subtitle={reason && visible(reason)} {icon} result={settled} failed={delivery?.status === "refused"}
  aside={delivery ? deliveryLine : undefined} role={settled ? "status" : undefined} tabindex={settled ? -1 : undefined}>
  {#if others && !settled}<p class="others" data-need-others>{others}</p>{/if}
  {#if !readOnly && !settled}
    <form autocomplete="off" onsubmit={event => { event.preventDefault(); if (action && !action.disabled && !busy) action.press(); }}>
      {@render children?.()}
      {#if error}<p class="error" role="alert">{error}</p>{/if}
      <div class="buttons">
        {#if start}<span class="start">{@render start()}</span>{/if}
        {#if onDecline}<button type="button" class="button button--secondary" disabled={busy} data-need-decline onclick={onDecline}>No</button>{/if}
        {#if action}<button type="submit" class="button button--primary" disabled={busy || action.disabled} data-need-action>{action.label}</button>{/if}
      </div>
    </form>
  {/if}
  {#if settled && error}<p class="error" role="alert">{error}</p>{/if}
</PermissionCard>

<style>
  form { margin-top:16px; display:grid; grid-template-columns:minmax(0, 1fr); gap:12px; }
  p { margin:8px 0 0; color:var(--tone-secondary); }
  .error { color:var(--cv-danger); }
  .buttons { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:8px; }
  .start { margin-inline-end:auto; }
  @container (max-width:460px) { .start { width:100%; } .button { flex:1; } .button--primary { flex:1.7; } }
</style>
