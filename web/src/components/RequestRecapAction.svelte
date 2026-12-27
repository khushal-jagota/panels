<script lang="ts">
  import Button from "./Button.svelte";
  import { requestRecap, unansweredRecapNote } from "../lib/recapRequest";

  let { kind, id, updatedAt, class: extraClass = "", variant = "ghost", note = $bindable(null), noteInline = true }: {
    kind: "ticket" | "manager" | "chief";
    id: string;
    /** When the shown recap was written. A newer one ends the block after an unanswered request. */
    updatedAt?: number | null;
    class?: string;
    variant?: "secondary" | "ghost";
    /** Why the server did not send the request. A host that places the button away from
     *  the recap (a page's top band) binds it and shows it under the recap, as staging. */
    note?: string | null;
    noteInline?: boolean;
  } = $props();

  let sending = $state(false);

  const unanswered = $derived(unansweredRecapNote({ kind, id }, updatedAt));
  const shownNote = $derived(unanswered ?? note);

  async function ask(): Promise<void> {
    if (sending || unanswered !== null) return;
    sending = true;
    // The emptied recap shows that one is coming, so a request that was sent gets no words.
    note = null;
    note = (await requestRecap({ kind, id }, updatedAt)).note;
    sending = false;
  }
</script>

<span class={`request-recap${extraClass ? ` ${extraClass}` : ""}`} data-request-recap={`${kind}:${id}`}>
  <!-- Use aria-disabled, not disabled: a disabled button loses focus, and inside a hover
       panel losing focus closes it. -->
  <Button
    {variant}
    class="request-recap-action"
    aria-disabled={sending || unanswered !== null}
    data-request-recap-action
    onclick={() => void ask()}
  >Ask for an update</Button>
  {#if shownNote && noteInline}<span class="request-recap-note" data-request-recap-note>{shownNote}</span>{/if}
</span>

<style>
  .request-recap { display:inline-flex; align-items:center; gap:var(--space-2); flex-wrap:wrap; }

  .request-recap-note { color:var(--tone-tertiary); font-size:var(--type-small); }
</style>
