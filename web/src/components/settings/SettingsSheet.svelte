<script lang="ts">
  import type { Snippet } from "svelte";
  import { closeDialog, dialogClosing, openDialog } from "../../lib/motion/presence";
  import "./settings.css";

  /* The one sheet of Settings: Add a machine, and signing a backend in or out. The page decides
     what Escape does, and whether a click beside the sheet does the same. */
  let { title, wide = false, scrimCancels = false, onCancel, onClosed, children, ...rest }: {
    title: string;
    wide?: boolean;
    scrimCancels?: boolean;
    onCancel: () => void;
    onClosed?: () => void;
    children: Snippet;
    [key: string]: unknown;
  } = $props();
  const heading = $props.id();
  let dialog: HTMLDialogElement;

  export function open(): void { openDialog(dialog); }
  /** Resolves once the sheet is gone. False when it opened again before that. */
  export function close(): Promise<boolean> { return closeDialog(dialog); }
  export function isOpen(): boolean { return dialog.open; }
  /** New content replaced the control that had focus. */
  export function focus(): void { dialog.focus(); }

  /* Chromium closes a dialog after a few Escapes, also when `cancel` refuses every one. So the
     key itself stops here. The window hears it, because a press that disables the focused
     control ("Creating…") leaves the focus on the page. */
  function escape(event: KeyboardEvent): void {
    if (event.key !== "Escape" || !dialog.open || event.defaultPrevented) return;
    event.preventDefault();
    if (!dialogClosing(dialog)) onCancel();
  }
</script>

<svelte:window onkeydown={escape} />

<!-- The click is for the pointer only. Escape and the sheet's own buttons close it from the keyboard. -->
<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions -->
<dialog bind:this={dialog} class="settings-sheet" class:settings-sheet--wide={wide} aria-labelledby={heading} tabindex="-1" {...rest}
  oncancel={event => { event.preventDefault(); onCancel(); }}
  onclose={event => { if (!event.currentTarget.open) onClosed?.(); }}
  onclick={event => { if (scrimCancels && event.target === event.currentTarget) onCancel(); }}>
  <div class="settings-sheet-body">
    <h2 id={heading}>{title}</h2>
    {@render children()}
  </div>
</dialog>

<style>
  .settings-sheet { width:440px; max-width:calc(100% - 2 * var(--space-4)); max-height:calc(100% - 2 * var(--space-4)); margin:auto; padding:0; overflow-y:auto; border:0; border-radius:var(--radius-lg); background:var(--surface-raised); color:var(--tone-primary); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); }
  :global(:root[data-theme="light"]) .settings-sheet { background:var(--surface-2); }
  .settings-sheet--wide { width:520px; }
  .settings-sheet:focus { outline:0; }
  .settings-sheet::backdrop { background:var(--scrim); }
  .settings-sheet-body { display:grid; grid-template-columns:minmax(0, 1fr); gap:var(--space-4); padding:var(--space-5); }
  h2 { margin:0; font-size:var(--type-page-section); font-weight:var(--weight-page-section); color:var(--tone-strong); overflow-wrap:anywhere; }
  .settings-sheet-body :global(p) { margin:0; font-size:var(--type-row); line-height:1.5; color:var(--tone-secondary); overflow-wrap:anywhere; }
  .settings-sheet-body :global(p strong) { color:var(--tone-strong); font-weight:500; }
  .settings-sheet-body :global(.settings-actions) { justify-content:flex-end; }
  .settings-sheet-body :global(.settings-input) { background:var(--surface-recessed); }
</style>
