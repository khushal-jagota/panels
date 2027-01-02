<script lang="ts">
  import { tick } from "svelte";
  import KeyCaps from "./KeyCaps.svelte";
  import { keyboardOverlay } from "../../lib/keyboard/layer.svelte";
  import { captureKeys, keysText } from "../../lib/capture/keys.svelte";
  import { canPoint } from "../../lib/capture/window";
  import { keyCap, type ShortcutId } from "../../lib/keyboard/shortcuts";
  import { closeDialog, openDialog } from "../../lib/motion/presence";

  let dialog = $state<HTMLDialogElement | null>(null);
  let returnFocus: HTMLElement | null = null;
  const open = $derived(keyboardOverlay.open === "sheet");
  let closing = $state(false);

  $effect(() => {
    const sheet = dialog;
    if (!sheet) return;
    if (open && (!sheet.open || closing)) {
      if (!sheet.open) returnFocus = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      closing = false;
      openDialog(sheet);
      void tick().then(() => dialog?.focus());
    } else if (!open && sheet.open && !closing) {
      closing = true;
      void closeDialog(sheet).then((closed) => {
        if (!closed) return;
        closing = false;
        if (returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
        returnFocus = null;
      });
    }
  });

  type Row = { name: string; id?: ShortcutId; caps?: string[] };
  const HANDS: Row[] = $derived([
    { name: "Write", caps: ["just type"] }, { name: "Decide, send, open", caps: ["↩"] }, { name: "The next card, the one before", caps: ["→", "←"] },
    { name: "Into the sidebar, into the page", caps: ["←", "→"] }, { name: "Move on the side where you are", caps: ["↑", "↓"] }, { name: "Read on", caps: ["space"] }, { name: "Back, and then the sidebar", caps: ["esc"] },
    ...(canPoint() ? [{ name: "Point at something", caps: [keysText(captureKeys.keys)] }] : []),
  ]);
  const JUMPS: Row[] = [
    { name: "Find anything", id: "commands" }, { name: "Approve, send or mark read", id: "approve" }, { name: "Send back", id: "sendBack" }, { name: "Open the task of a card", id: "openTicket" },
    { name: "Review, and back", id: "review" }, { name: "Calendar", id: "calendar" }, { name: "Usage", id: "usage" }, { name: "Settings, and back", id: "settings" }, { name: "Hide the sidebar", id: "sidebar" },
  ];

  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== "Escape" && event.key !== "?") return;
    event.preventDefault();
    event.stopPropagation();
    keyboardOverlay.open = null;
  }
</script>

{#snippet group(name: string, rows: Row[])}
  <div class="sheet-group">{name}</div>
  {#each rows as row (row.name)}
    <div class="sheet-row" data-shortcut-row={row.id ?? row.name}>
      <span>{row.name}</span>
      {#if row.id}<KeyCaps id={row.id} />{:else}<span class="sheet-caps" aria-hidden="true">{#each row.caps ?? [] as cap (cap)}<kbd>{keyCap(cap)}</kbd>{/each}</span>{/if}
    </div>
  {/each}
{/snippet}

<dialog class="shortcut-sheet" bind:this={dialog} aria-label="Keyboard shortcuts" tabindex="-1" data-shortcut-sheet
  oncancel={(event) => { event.preventDefault(); keyboardOverlay.open = null; }} onkeydown={onKeydown}
  onclick={(event) => { if (event.target === dialog) keyboardOverlay.open = null; }}>
  {#if open || closing}
    <h2>Keyboard shortcuts</h2>
    <div class="sheet-columns">
      <div>{@render group("Your hands know these", HANDS)}</div>
      <div>{@render group(`Hold ${keyCap("⌘").replace("+", "")} to see these`, JUMPS)}</div>
    </div>
  {/if}
</dialog>

<style>
  .shortcut-sheet { width:min(820px, calc(100% - 32px)); max-width:none; max-height:calc(100% - 40px - min(14vh, 120px)); margin:min(14vh, 120px) auto auto; padding:18px 22px 16px; border:0; border-radius:var(--radius-lg);
    background:var(--surface-raised); color:var(--tone-primary); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-dialog); overflow:auto; outline:0; }
  .shortcut-sheet::backdrop { background:var(--scrim); }
  h2 { margin:0 0 14px; font-size:var(--type-page-section); font-weight:var(--weight-title); color:var(--tone-strong); }
  .sheet-columns { display:grid; grid-template-columns:1fr 1fr; gap:0 32px; }
  @media (max-width:860px) { .sheet-columns { grid-template-columns:1fr; } }
  .sheet-group { margin:14px 0 4px; font-size:11px; font-weight:500; letter-spacing:.06em; text-transform:uppercase; color:var(--tone-tertiary); }
  .sheet-columns > div > .sheet-group:first-child { margin-top:0; }
  .sheet-row { display:flex; align-items:center; justify-content:space-between; gap:var(--space-3); height:30px; border-bottom:var(--border-hairline) solid var(--border-color); font-size:var(--type-row); color:var(--tone-primary); }
  .sheet-row:last-child { border-bottom:0; }
  .sheet-caps { display:inline-flex; gap:var(--space-1); }
  .sheet-caps kbd { display:inline-block; min-width:20px; padding:0 5px; border-radius:var(--radius-sm); background:var(--surface-selected); color:var(--tone-secondary);
    font:var(--weight-small) var(--type-small)/18px var(--font-ui); text-align:center; }
</style>
