<script lang="ts">
  /** What the sidebar shows about the keys: how to get there, and, once there, what the keys do. */
  import { onMount } from "svelte";
  import { keyCap } from "../../lib/keyboard/shortcuts";
  import { stageSidebar } from "../../lib/stage/frame.svelte";
  let on = $state(false);
  onMount(() => {
    const watch = new MutationObserver(() => { on = document.documentElement.hasAttribute("data-sidebar-keys"); });
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ["data-sidebar-keys"] });
    return () => watch.disconnect();
  });
</script>
{#if !stageSidebar.hidden}
  <div class="sidebar-keys" class:on aria-hidden="true" data-sidebar-hint>
    {#if on}<kbd>↑</kbd><kbd>↓</kbd><kbd>{keyCap("↩")}</kbd>{:else}<kbd>esc</kbd>{/if}
  </div>
{/if}
<style>
  /* A sign that has no room between the button and the Focus switch wraps out of sight. */
  .sidebar-keys { --keys-left:calc(var(--stage-toggle-left) + var(--window-control-size) + 8px); position:absolute; left:var(--keys-left); top:calc((var(--stage-card-height) - 20px) / 2); display:flex; flex-wrap:wrap; gap:20px 4px;
    width:calc(var(--rail-width) - 2 * var(--stage-gap) - var(--keys-left) - 74px); height:20px; overflow:hidden; pointer-events:none; }
  kbd { min-width:20px; height:20px; box-sizing:border-box; padding:0 6px; border-radius:var(--radius-sm); color:var(--tone-tertiary); font:500 12px/20px var(--font-ui); text-align:center; }
  .on kbd { background:var(--tone-strong); color:var(--surface-1); }
  /* On the focused row alone: every element of the sidebar would inherit the values and be styled again. */
  :global(:root[data-sidebar-keys] :is(.workspace-rail, [data-stage-bottom-card]) :is(:focus-visible, .rail-wash--focus)) { --focus-ring:var(--tone-strong); --focus-width:2px; }
  :global([data-page-frame]) { transition:opacity var(--motion-base) var(--motion-ease); }
  :global(:root[data-sidebar-keys] [data-page-frame]) { opacity:.78; }
</style>
