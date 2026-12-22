<script lang="ts">
  import Button from "./Button.svelte";
  /* The owner's ask for a fresh recap, in the quiet action voice.
   *
   * The same words in every place it appears, because it does the same thing in every
   * place: it sends one message to the agent behind this piece of work.
   *
   * Pressing clears the recap and the server records the ask, so a page can say one is
   * being written — after a reload, and for a request somebody else made. Nothing is
   * held here but the moment between the press and the server answering.
   */
  import { requestRecap, unansweredRecapNote } from "../lib/recapRequest";

  let { kind, id, updatedAt, class: extraClass = "", variant = "ghost", note = $bindable(null), noteInline = true }: {
    kind: "ticket" | "manager" | "chief";
    id: string;
    /** When the shown recap was written. A newer one ends the block after an unanswered request. */
    updatedAt?: number | null;
    class?: string;
    /** A quiet text action, as staging (the ghost); a host may ask for the secondary fill. */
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
  <!-- It stays put and keeps its words through all of this. A control that vanishes or
       renames itself when pressed moves the page under the hand that pressed it.
       Marked rather than disabled: a disabled control loses focus the instant it is
       pressed, and inside a hover panel losing focus is how the panel decides you left. -->
  <Button
    {variant}
    class="request-recap-action"
    aria-disabled={sending || unanswered !== null}
    data-request-recap-action
    onclick={() => void ask()}
  >Ask for a recap</Button>
  {#if shownNote && noteInline}<span class="request-recap-note" data-request-recap-note>{shownNote}</span>{/if}
</span>

<style>
  .request-recap { display:inline-flex; align-items:center; gap:var(--space-2); flex-wrap:wrap; }

  .request-recap-note { color:var(--tone-tertiary); font-size:var(--type-small); }
</style>
