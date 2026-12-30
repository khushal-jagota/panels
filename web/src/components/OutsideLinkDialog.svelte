<script lang="ts">
  /** Asks before a page of an agent that asks first opens another site. */
  import { untrack } from "svelte";
  import { openDialog, closeDialog, POP_AWAY } from "../lib/motion/presence";
  import { outsideLink, SHOWN_CHARACTERS } from "../lib/outsideLink.svelte";
  import Button from "./Button.svelte";

  const heading = $props.id();
  let dialog: HTMLDialogElement;
  /** It stays while the dialog leaves. */
  let address = $state("");
  const site = $derived(address && new URL(address).host);
  const left = $derived(address.length - SHOWN_CHARACTERS);
  /** A person has time to read the address first. */
  let isReady = $state(false);
  $effect(() => {
    const asked = outsideLink.address;
    if (asked === null) return;
    isReady = false;
    const wait = setTimeout(() => { isReady = true; }, 1000);
    untrack(() => { address = asked; openDialog(dialog, { away: POP_AWAY }); });
    return () => clearTimeout(wait);
  });
  function close(): void {
    outsideLink.close();
    void closeDialog(dialog, { away: POP_AWAY });
  }
  function open(): void {
    if (!isReady) return;
    window.open(address, "_blank", "noopener,noreferrer");
    close();
  }
</script>

<dialog bind:this={dialog} aria-labelledby={heading} data-outside-link oncancel={(event) => { event.preventDefault(); close(); }}>
  <form method="dialog" onsubmit={(event) => { event.preventDefault(); open(); }}>
    <h2 id={heading}>Open {site}?</h2>
    <p class="address">{address.slice(0, SHOWN_CHARACTERS)}{#if left > 0}<span> and {left} more {left === 1 ? "character" : "characters"}</span>{/if}</p>
    <footer><Button variant="ghost" onclick={close}>Cancel</Button><Button type="submit" variant="primary" disabled={!isReady}>Open</Button></footer>
  </form>
</dialog>

<style>
  dialog { width:min(var(--desktop-dialog-width), calc(100% - var(--space-5))); margin:auto; padding:0; border:var(--border-hairline) solid var(--border-color); border-radius:var(--radius-lg); background:var(--surface-2); color:var(--text-default); box-shadow:var(--shadow-float); }
  dialog::backdrop { background:var(--scrim); }
  form { display:flex; flex-direction:column; gap:var(--space-3); padding:var(--space-5); }
  h2 { margin:0; color:var(--tone-strong); font-size:var(--type-row); font-weight:var(--weight-title); overflow-wrap:anywhere; }
  p { margin:0; color:var(--tone-secondary); }
  .address { max-height:40vh; overflow:auto; overflow-wrap:anywhere; }
  .address span { color:var(--tone-tertiary); }
  footer { display:flex; justify-content:flex-end; gap:var(--space-2); margin-top:var(--space-2); }
</style>
