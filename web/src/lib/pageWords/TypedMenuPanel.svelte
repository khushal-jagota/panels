<script lang="ts">
  import { floatingPanel } from "../floatingPanel";
  import Icon from "./Icon.svelte";
  import type { TypedMenu } from "./typedMenu.svelte";

  let { menu }: { menu: TypedMenu } = $props();

  const at = $derived(menu.at);
  const anchor = $derived(at && { getBoundingClientRect: () => at() ?? new DOMRect() });
  const show = (isHere: boolean) => (row: HTMLElement) => { if (isHere) row.scrollIntoView({ block: "nearest" }); };
</script>

{#if anchor && menu.choices.length}
  <div class="typed-menu popover-panel" role="listbox" aria-label="Blocks" popover="manual" {@attach floatingPanel(anchor, "bottom-start", undefined, 340)}>
    <div class="rows">
      {#each menu.choices as choice, index (choice.id)}
        <button type="button" role="option" aria-selected={menu.index === index} class:cursor={menu.index === index} tabindex="-1" {@attach show(menu.index === index)}
          onpointermove={() => (menu.index = index)} onpointerdown={event => event.preventDefault()} onclick={() => menu.take(index)}>
          <Icon name={choice.icon} /><span>{choice.name}</span>{#if choice.sign}<small>{choice.sign}</small>{/if}
        </button>
      {/each}
    </div>
  </div>
{/if}

<style>
  .typed-menu { box-sizing:border-box; width:240px; padding:var(--space-1); overflow:hidden; border-radius:var(--radius-lg); background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); }
  .rows { max-height:min(332px, calc(var(--panel-room, 340px) - 2 * var(--space-1))); overflow-y:auto; scrollbar-width:thin; }
  button { display:flex; align-items:center; gap:9px; width:100%; min-height:32px; padding:6px 10px; border:0; border-radius:var(--radius-md); background:none; color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-row); text-align:left; cursor:pointer; }
  button :global(svg) { color:var(--tone-tertiary); }
  .typed-menu .cursor { background:var(--state-step); color:var(--tone-strong); }
  span { flex:1; min-width:0; }
  small { color:var(--tone-tertiary); font-family:var(--font-mono); font-size:11px; }
  @media (hover:hover) and (pointer:fine) and (min-width:721px) {
    .typed-menu .cursor { background:none; box-shadow:inset 0 0 0 99px var(--key-step), var(--key-shadow); }
    .typed-menu { padding:var(--popover-pad); }
  }
  @media (pointer: coarse) { button { min-height:44px; } }
</style>
