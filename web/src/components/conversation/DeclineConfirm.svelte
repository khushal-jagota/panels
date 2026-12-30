<script lang="ts">
  /** Asks before a decline throws an answer away. Chat and Review share it. `ask()` resolves true only
   *  when the person confirms. Cancel, Escape and a change of question all resolve false. */
  import { tick } from "svelte";
  import Button from "../Button.svelte";
  import { closeDialog, openDialog, POP_AWAY } from "../../lib/motion/presence";
  import { closesWithBack } from "../../lib/pageMove/travel.svelte";

  /** The conversation and the request that the decline is for. */
  let { subject }: { subject: string } = $props();
  let dialog: HTMLDialogElement;
  let settle: ((confirmed: boolean) => void) | null = null;
  const heading = $props.id();

  export async function ask(): Promise<boolean> {
    if (settle) return false;
    const answer = new Promise<boolean>((resolve) => { settle = resolve; });
    openDialog(dialog, { away: POP_AWAY });
    await tick();
    dialog?.querySelector<HTMLButtonElement>("[data-decline-cancel]")?.focus();
    return answer;
  }

  function finish(confirmed: boolean): void {
    if (!settle) return;
    const resolve = settle;
    settle = null;
    if (dialog) void closeDialog(dialog, { away: POP_AWAY });
    resolve(confirmed);
  }

  // Runs when the subject changes and when the card leaves.
  $effect(() => { subject; return () => finish(false); });
</script>

<!-- Until the dialog is closed, Escape must not close the conversation under it, and a number must not
     choose an answer. The dialog's own buttons and Escape still work. -->
<svelte:window onkeydowncapture={(event) => { if (dialog?.open) event.stopPropagation(); }} />

<dialog bind:this={dialog} {@attach closesWithBack} aria-labelledby={heading} aria-describedby={`${heading}-detail`} data-decline-confirm
  oncancel={(event) => { event.preventDefault(); finish(false); }}>
  <h2 id={heading}>Decline this question?</h2>
  <p id={`${heading}-detail`}>The staff member goes on without your answer. What you entered is deleted.</p>
  <footer>
    <Button variant="ghost" data-decline-cancel onclick={() => finish(false)}>Cancel</Button>
    <Button variant="primary" data-decline-confirmed onclick={() => finish(true)}>Decline</Button>
  </footer>
</dialog>

<style>
  dialog { width: min(var(--desktop-dialog-width), calc(100% - var(--space-5))); margin: auto; padding: var(--space-5); border: var(--border-hairline) solid var(--border-color); border-radius: var(--radius-lg); background: var(--surface-2); color: var(--text-default); box-shadow: var(--shadow-float); text-align: start; }
  dialog::backdrop { background: var(--scrim); }
  h2 { margin: 0; color: var(--tone-strong); font-size: var(--type-row); font-weight: var(--weight-title); }
  p { margin: var(--space-3) 0 0; color: var(--tone-secondary); }
  footer { display: flex; justify-content: flex-end; gap: var(--space-2); margin-top: var(--space-5); }
</style>
