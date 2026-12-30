<script lang="ts">
  /* The first button of a page's top line on a phone. A root page opens the sidebar, and any other
     page and the open conversation go one level out. */
  import { goOut, phonePageLevel, phonePlace } from "../../lib/pageMove/travel.svelte";
  import { phoneTopButton, showTopButton } from "../../lib/phone/topButton.svelte";

  let { back = false, standIn = false, ...attributes }: { back?: boolean; standIn?: boolean; [attribute: string]: unknown } = $props();
  $effect(() => { if (!standIn && !back) return showTopButton(); });
  const level = $derived(phonePageLevel(phonePlace.hash));
  const goesBack = $derived(back || level.parent !== null);
  const waits = $derived(!goesBack && !phonePlace.hash.startsWith("#/review") && phoneTopButton.reviewWaits && !phoneTopButton.unreachable);
  const label = $derived(goesBack ? "Back" : phoneTopButton.unreachable ? "Open sidebar — cannot reach Regular Staff" : waits ? "Open sidebar, something waits in Review" : "Open sidebar");
</script>

{#if phonePlace.on}
  <button type="button" class="phone-top-button" class:phone-top-button--named={goesBack && !back && level.label} aria-label={label} data-phone-top-button={goesBack ? "back" : "sidebar"} onclick={goOut} {...attributes}>
    {#if goesBack}
      <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M12.5 4 6.5 10l6 6" /></svg>
      {#if !back && level.label}<span>{level.label}</span>{/if}
    {:else}
      <svg viewBox="0 0 20 20" aria-hidden="true"><rect x="2" y="3.5" width="16" height="13" rx="3" /><path d="M8 3.8v12.4M4.4 6.7h1.4M4.4 9.2h1.4" /></svg>
      {#if waits || phoneTopButton.unreachable}<i class:unreachable={phoneTopButton.unreachable} data-phone-top-dot={phoneTopButton.unreachable ? "unreachable" : "review"}></i>{/if}
    {/if}
  </button>
{/if}

<style>
  .phone-top-button { position:relative; flex:none; display:inline-flex; align-items:center; justify-content:center; width:44px; height:44px; margin:-8px 0 -8px -12px; padding:0; border:0; border-radius:var(--radius-lg); background:none; color:var(--tone-secondary); font:inherit; font-size:var(--type-row); cursor:pointer; }
  .phone-top-button--named { width:auto; padding-right:var(--space-3); }
  .phone-top-button--named svg { margin:0 var(--space-1) 0 12px; }
  .phone-top-button:active { background:var(--wash-hover); color:var(--tone-strong); }
  .phone-top-button:focus-visible { outline:var(--focus-width) solid var(--focus-ring); outline-offset:calc(-1 * var(--focus-width)); }
  svg { flex:none; width:20px; height:20px; fill:none; stroke:currentColor; stroke-width:1.6; stroke-linecap:round; stroke-linejoin:round; }
  i { position:absolute; top:9px; left:28px; width:8px; height:8px; border-radius:50%; background:var(--accent-bright); box-shadow:0 0 0 2px var(--surface-1); }
  i.unreachable { background:var(--accent-error); }
</style>
