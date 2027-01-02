<script lang="ts">
  import { floatingPanel } from "../lib/floatingPanel";

  type Choice = { value:string; label:string; kind:"main" | "decline" | "more" };
  let { choices, disabled, connection = false, review = false, onanswer }: {
    choices: Choice[];
    disabled:boolean;
    connection?:boolean;
    review?:boolean;
    onanswer:(value:string)=>void;
  } = $props();

  const main = $derived(choices.find(item => item.kind === "main"));
  const no = $derived(choices.find(item => item.kind === "decline"));
  const more = $derived(choices.filter(item => item !== main && item !== no));
  let trigger = $state<HTMLButtonElement>();
  let menu = $state<HTMLElement>();
  let open = $state(false);
  const items = () => Array.from(menu?.querySelectorAll("button") ?? []);
  function close() { open = false; trigger?.focus(); }
  function key(event:KeyboardEvent) {
    if (event.key === "Tab") { close(); return; }
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(); return; }
    if (!["ArrowDown","ArrowUp","Home","End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = items();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 : index + (event.key === "ArrowUp" ? -1 : 1);
    buttons[(next + buttons.length) % buttons.length]?.focus();
  }
  function outside(event:PointerEvent) {
    const node = event.target as Node;
    if (!menu?.contains(node) && !trigger?.contains(node)) open = false;
  }
</script>

<svelte:window onpointerdown={outside} />

{#snippet answer(item:Choice, primary = false, inMenu = false)}
  <button type="button" class={inMenu ? "option" : primary ? "button button--primary" : "button button--secondary"}
    role={inMenu ? "menuitem" : undefined}
    data-review-ask-option={review ? item.value : undefined}
    data-connection-answer={connection ? item.value : undefined}
    data-conversation-ask-choice={!connection && !review ? item.value : undefined}
    data-conversation-ask-action={!connection && !review ? item.value : undefined}
    {disabled} onclick={() => { if (inMenu) close(); onanswer(item.value); }}>{item.label}</button>
{/snippet}

{#if no}{@render answer(no)}{/if}
{#if main || more.length}
  <span class="group" class:split={main && more.length > 0}>
    {#if main}{@render answer(main, true)}{/if}
    {#if more.length}
      <button type="button" class="button button--primary more" aria-haspopup="menu" aria-label="More answers" aria-expanded={open}
        bind:this={trigger} {disabled} onclick={() => open = !open}>
        {#if !main}More answers{/if}
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m4 6 4 4 4-4"/></svg>
      </button>
      {#if open}
        <div class="menu popover-panel" role="menu" aria-label="More answers" tabindex="-1" popover="manual" bind:this={menu}
          onkeydown={key} {@attach floatingPanel(trigger ?? null, "bottom-end", () => items()[0]?.focus({preventScroll:true}))}>
          {#each more as item (item.value)}{@render answer(item,false,true)}{/each}
        </div>
      {/if}
    {/if}
  </span>
{/if}

<style>
  .button { border-radius:8px; white-space:normal; min-height:30px; height:auto; padding:5px 12px; line-height:20px; }
  .group { display:inline-flex; max-width:100%; }
  .split .button:first-child { border-radius:8px 0 0 8px; }
  .split .more { width:30px; padding:0; margin-left:1px; border-radius:0 8px 8px 0; }
  .menu { overflow:auto; border:0; background:var(--surface-raised); box-shadow:0 0 0 1px var(--border-raised), var(--shadow-float); width:max-content; max-width:min(320px,80vw); padding:4px; border-radius:12px; }
  .option { display:block; width:100%; padding:8px 10px; border:0; border-radius:8px; background:none; text-align:left; font-size:13.5px; color:var(--tone-strong); cursor:pointer; }
  .option:hover,.option:focus-visible { background:var(--button-secondary-fill); }
  @container (max-width:460px) { .button { flex:1; } .group { flex:1.7; } .split .more { flex:none; width:40px; } }
</style>
