<script lang="ts">
  import { onMount } from "svelte";
  import Button from "../Button.svelte";
  import { closeDialog, openDialog } from "../../lib/motion/presence";
  import { closesWithBack } from "../../lib/pageMove/travel.svelte";

  let { onclose }: { onclose: () => void } = $props();
  const AWAY = { y: 320 };
  let dialog: HTMLDialogElement;
  const heading = $props.id();

  onMount(() => openDialog(dialog, { away: AWAY }));
  function close(event?: Event): void {
    event?.preventDefault();
    void closeDialog(dialog, { away: AWAY }).then((closed) => { if (closed) onclose(); });
  }
</script>

<!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (Escape closes it too) -->
<dialog bind:this={dialog} {@attach closesWithBack} aria-labelledby={heading} data-install-steps oncancel={close} onclick={(event) => { if (event.target === dialog) close(); }}>
  <div class="sheet">
    <h2 id={heading}>Keep it on your Home Screen</h2>
    <ol>
      <li>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 15V3.5M8 7l4-3.5L16 7M7 10.5H5.5v10h13v-10H17" /></svg>
        <div>Press Share<span>If you do not see it, press the three dots first.</span></div>
      </li>
      <li>
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4" /><path d="M12 8.5v7M8.5 12h7" /></svg>
        <div>Press Add to Home Screen<span>It is lower in the list.</span></div>
      </li>
    </ol>
    <Button variant="primary" onclick={() => close()}>Done</Button>
  </div>
</dialog>

<style>
  dialog { width: 100%; max-width: 100%; margin: auto 0 0; padding: 0; border: 0; border-radius: var(--radius-lg) var(--radius-lg) 0 0; background: var(--surface-2); color: var(--text-default); box-shadow: var(--shadow-float); }
  dialog::backdrop { background: var(--scrim); }
  .sheet { display: flex; flex-direction: column; gap: var(--space-4); padding: var(--space-5) var(--space-5) calc(var(--space-5) + env(safe-area-inset-bottom)); }
  h2 { margin: 0; color: var(--tone-strong); font-size: var(--type-row); font-weight: var(--weight-title); }
  ol { display: grid; gap: var(--space-4); margin: 0; padding: 0; list-style: none; }
  li { display: flex; align-items: center; gap: var(--space-3); }
  li span { display: block; color: var(--tone-secondary); }
  svg { flex: none; width: 24px; height: 24px; fill: none; stroke: var(--accent-bright); stroke-width: 1.7; stroke-linecap: round; stroke-linejoin: round; }
  .sheet :global(.button) { justify-content: center; min-height: 44px; }
</style>
