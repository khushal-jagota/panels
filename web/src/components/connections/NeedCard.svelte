<script lang="ts">
  import type { Snippet } from "svelte";
  import type { RequestDelivery } from "../../../../server/shared/conversationView";
  import LinkedText from "../LinkedText.svelte";
  import ConversationNote from "../conversation/items/ConversationNote.svelte";
  import CardDelivery from "./CardDelivery.svelte";
  import CardRow from "./CardRow.svelte";

  /* The one shape of "Needs a sign-in" and "Needs a key", in the chat and in Review. */
  let { icon, label, name, reason = null, requester = null, alsoWaiting = [], settled = null, delivery = null, readOnly = false, busy = false, error = null,
    action, onDecline, onRetry = () => {}, start, children }: {
    icon: Snippet;
    /** What it needs, such as "Needs a key". */
    label: string;
    name: string;
    /** The words of the agent. */
    reason?: string | null;
    /** Who asks, where the screen does not say it. */
    requester?: string | null;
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
  let open = $state(true);
  const NAMED = 5;
  const others = $derived.by(() => {
    const names = alsoWaiting.length > NAMED ? [...alsoWaiting.slice(0, NAMED), `${alsoWaiting.length - NAMED} more`] : alsoWaiting;
    return names.length ? `${new Intl.ListFormat("en-US").format(names)} also ${names.length === 1 ? "waits" : "wait"} for this.` : null;
  });
</script>

<section class="need-card" aria-label={settled ?? `${label}: ${name}`}>
  {#if settled !== null}
    <CardRow {icon} label={settled} end={requester} />
    <CardDelivery {delivery} {readOnly} {busy} {onRetry} />
    {#if error}<p class="error" role="alert">{error}</p>{/if}
  {:else if readOnly}
    <CardRow {icon} {label} preview={name} end={requester} accent />
    {#if reason}<ConversationNote><LinkedText text={reason} /></ConversationNote>{/if}
  {:else}
    <CardRow {icon} {label} preview={name} end={requester} accent bind:open>
      {#if reason}<p><LinkedText text={reason} /></p>{/if}
      {#if others}<p class="others" data-need-others>{others}</p>{/if}
      <form autocomplete="off" onsubmit={event => { event.preventDefault(); if (action && !action.disabled && !busy) action.press(); }}>
        {@render children?.()}
        {#if error}<p class="error" role="alert">{error}</p>{/if}
        <div class="buttons">
          {#if start}<span class="start">{@render start()}</span>{/if}
          {#if onDecline}<button type="button" class="button button--secondary" disabled={busy} data-need-decline onclick={onDecline}>Decline</button>{/if}
          {#if action}<button type="submit" class="button button--primary" disabled={busy || action.disabled} data-need-action>{action.label}</button>{/if}
        </div>
      </form>
    </CardRow>
  {/if}
</section>

<style>
  .need-card { min-width:0; font-family:var(--cv-font); }
  form { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--cv-s3); white-space:normal; }
  p { margin:0; color:var(--cv-t1); }
  .others { color:var(--cv-system-ink); }
  .error { color:var(--cv-danger); }
  .buttons { display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:var(--cv-s2); }
  .start { margin-inline-end:auto; }
</style>
