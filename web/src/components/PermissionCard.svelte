<script lang="ts">
  import LinkedText from "./LinkedText.svelte";
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";
  import { untrack } from "svelte";

  let { title, linked = false, subtitle, icon, request, children, actions, result = null, failed = false, aside, ...attrs }: {
    title: string;
    linked?:boolean;
    subtitle?: string | null;
    icon?: Snippet;
    request?: Snippet;
    children?: Snippet;
    actions?: Snippet;
    result?: string | null;
    failed?: boolean;
    aside?: Snippet;
  } & Omit<HTMLAttributes<HTMLElement>, "title" | "children"> = $props();

  const done = $derived(result !== null);
  let open = $state(untrack(() => !done || failed));
  let height = $state(0);
  let all = $state(false);
  $effect.pre(() => {
    open = !done || failed;
    all = false;
  });
</script>

{#snippet heading()}
  <span class="tile" aria-hidden="true">
    {#if icon}{@render icon()}
    {:else if title === "Change files"}
      <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-linejoin="round" aria-hidden="true"><path d="M4 2.5h5l3 3v8H4z M9 2.5v3h3 M6 8h4M6 10h4" /></svg>
    {:else if title === "Use the internet"}
      <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><circle cx="8" cy="8" r="6"/><ellipse cx="8" cy="8" rx="2.6" ry="6"/><path d="M2 8h12"/></svg>
    {:else}
      <svg width="18" height="18" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="m3 4.5 3.5 3.5L3 11.5M8.5 11.5H13" /></svg>
    {/if}
  </span>
  <span class="words"><strong>{#if linked}<LinkedText text={title} />{:else}{title}{/if}</strong>{#if done}<span class:failed aria-live="polite">{result}</span>{/if}
    {#if subtitle && (!done || open)}<span class="sub">{#if linked}<LinkedText text={subtitle} />{:else}{subtitle}{/if}</span>{/if}
  </span>
  {#if request}<svg class="chevron" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="m6 4 4 4-4 4"/></svg>{/if}
{/snippet}

<section class="permission-card" aria-label={title} {...attrs}>
  <div class="card" class:done>
    <div class="top">
      <div class="head">
        {#if request}<button type="button" class="toggle card-line disclosure-row" aria-label={title} aria-expanded={open} onclick={() => open = !open}></button>{/if}
        {@render heading()}
      </div>
      {@render aside?.()}
    </div>
    {#if request}
      <div class="fold" class:open inert={!open}>
        <div><div class="well">
          <div class="cut" class:long={height > 360 && !all}>
            <div class="request" bind:offsetHeight={height}>{@render request()}</div>
          </div>
          {#if height > 360 && !all}<button type="button" class="show" onclick={() => all = true}>Show all</button>{/if}
        </div></div>
      </div>
    {/if}
    {@render children?.()}
    {#if actions && !done}<div class="actions">{@render actions()}</div>{/if}
  </div>
</section>

<style>
  .permission-card { container-type:inline-size; min-width:0; width:100%; color:var(--tone-primary); font:400 13.5px/20px var(--cv-font); overflow-wrap:anywhere; }
  .card { padding:20px; border-radius:12px; background:var(--page-card-fill); box-shadow:var(--page-card-lift); transition:padding var(--timing-move-duration), background var(--timing-move-duration), box-shadow var(--timing-move-duration); }
  .head,.top,.actions { display:flex; gap:12px; align-items:center; min-width:0; }
  .head { flex:1; text-align:left; color:var(--tone-secondary); }
  button { background:none; border:0; font:inherit; cursor:pointer; }
  .toggle { position:absolute; inset:-8px; border-radius:10px; }
  .head { position:relative; }
  .head :global(a) { position:relative; }
  .tile { flex:none; width:36px; height:36px; border-radius:10px; display:grid; place-items:center; background:var(--surface-recessed); }
  .words { min-width:0; flex:1; }
  strong { color:var(--tone-strong); font:600 15px/22px var(--cv-font); }
  .sub { display:block; font-size:12.5px; line-height:18px; white-space:pre-wrap; }
  .chevron { flex:none; color:var(--tone-tertiary); transition:transform var(--timing-move-duration); }
  [aria-expanded=true] ~ .chevron { transform:rotate(90deg); }
  .fold { display:grid; grid-template-rows:0fr; transition:grid-template-rows var(--timing-move-duration); }
  .fold>div { min-height:0; overflow:hidden; visibility:hidden; transition:visibility var(--timing-move-duration); }
  .fold.open { grid-template-rows:1fr; }
  .open>div { visibility:visible; }
  .well { margin-top:16px; border-radius:10px; background:var(--surface-recessed); overflow:hidden; }
  .cut.long { max-height:360px; overflow:hidden; mask-image:linear-gradient(#000 calc(100% - 48px),transparent); }
  .request { padding:9px 14px; display:grid; grid-template-columns:minmax(0,1fr); gap:6px; }
  .request :global(pre) { margin:0; font:12.5px/1.6 var(--cv-mono); white-space:pre-wrap; overflow-wrap:anywhere; color:var(--tone-strong); }
  .show { width:100%; min-height:34px; color:var(--tone-secondary); font-size:12.5px; }
  .actions { flex-wrap:wrap; justify-content:flex-end; gap:8px; margin-top:16px; }
  .done { padding:4px 8px; background:transparent; box-shadow:none; }
  .done .head { gap:8px; font-size:12.5px; line-height:18px; min-height:32px; }
  .done strong { font:500 12.5px/18px var(--cv-font); margin-right:8px; }
  .done .tile { width:18px; height:18px; background:none; }
  .done .well { margin-top:4px; }
  .failed { color:var(--cv-danger); }
  @container (max-width:460px) {
    .card:not(.done) { padding:16px; }
    .done .top { flex-wrap:wrap; gap:6px; }
    .done .head { flex-basis:100%; }
    .card :global(.button) { min-height:40px; }
  }
  @media (prefers-reduced-motion:reduce) { .card,.fold,.fold>div,.chevron { transition:none; } }
</style>
