<script lang="ts">
  import type { Snippet } from "svelte";
  import type { BackendMarkPresentation } from "../../lib/drivers/presentation";
  import { fold } from "../../lib/motion/fold";
  import { lightsOnChange } from "../../lib/packages/lightsOnChange";
  import BackendMark from "../conversation/BackendMark.svelte";

  /* A part of a package that opens in place. The row stays at the top while its content is on the
     screen. */
  let { id, title, nested = false, line, model, open, onToggle, children }: {
    id: string;
    nested?: boolean;
    title: string;
    line?: string;
    model?: { mark: BackendMarkPresentation | null; name: string; effort: string };
    open: boolean;
    onToggle: (row: HTMLElement) => void;
    children: Snippet;
  } = $props();
  // The content stays while its row closes.
  let shown = $state(false);
  $effect.pre(() => { if (open) shown = true; });
  let row: HTMLButtonElement;
  let height = $state(0);
</script>

<div class="item" class:open class:nested data-package-section={id} data-package-open={open || undefined} style:--row-height={`${height}px`}>
  <button type="button" class="row settings-row--link" aria-expanded={open} aria-controls={open ? `package-section-${id}` : undefined} bind:this={row} bind:offsetHeight={height} onclick={() => onToggle(row)}>
    <span class="label"><span class="title">{title}</span>{#if line}<span class="line"><span {@attach lightsOnChange(() => line)}>{line}</span></span>{/if}</span>
    {#if model}<span class="model" title="Suggested model and effort">{#if model.mark}<BackendMark mark={model.mark} />{/if}<span>{model.name}{#if model.effort}{" "}<small>{model.effort}</small>{/if}</span></span>{/if}
    <svg class="chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>
  </button>
  <div class="fold" id={`package-section-${id}`} inert={!open} use:fold={{ open, follows: false, onclosed: () => { shown = false; } }}>
    <div class="inside">{#if nested || shown}{@render children()}{/if}</div>
  </div>
</div>

<style>
  .item { position:relative; }
  :global(.item) + .item::before { content:""; position:absolute; top:0; left:var(--page-card-pad); right:var(--page-card-pad); border-top:var(--border-hairline) solid var(--border-color); pointer-events:none; }
  .row { position:relative; z-index:5; display:flex; align-items:center; gap:var(--space-4); width:100%; min-height:54px; padding:var(--space-3) var(--page-card-pad); border:0; background:transparent; color:inherit; font-family:var(--font-ui); text-align:left; cursor:pointer; --focus-offset:calc(-1 * var(--focus-width)); transition:background var(--motion-fast) var(--motion-ease); }
  .open > .row { position:sticky; top:0; background:linear-gradient(var(--page-card-fill), var(--page-card-fill)), var(--surface-1); }
  .nested > .row { position:relative; z-index:auto; min-height:44px; background:transparent; }
  .nested .title { color:var(--tone-secondary); font-size:var(--type-small); }
  .row:focus-visible { border-radius:var(--page-card-radius); }
  .label { flex:1; min-width:0; }
  .title { display:block; font-size:var(--type-body); font-weight:500; line-height:1.4; color:var(--tone-primary); overflow-wrap:anywhere; }
  .line { display:block; margin-top:2px; max-width:62ch; font-size:var(--type-small); line-height:1.45; color:var(--tone-tertiary); overflow-wrap:anywhere; text-wrap:pretty; }
  .model { flex:none; display:inline-flex; align-items:center; gap:var(--space-2); color:var(--tone-secondary); font-size:var(--type-row); opacity:0; transition:opacity var(--timing-state-duration) var(--timing-ease); }
  .model small { font-size:inherit; color:var(--tone-tertiary); }
  .open .model { opacity:1; }
  .chevron { flex:none; width:14px; height:14px; margin-left:-6px; color:var(--tone-faint); transition:transform var(--timing-move-duration) var(--timing-ease), color var(--motion-fast) var(--motion-ease); }
  .row:hover .chevron { color:var(--tone-secondary); }
  .open > .row > .chevron { transform:rotate(180deg); }
  .fold { overflow:clip; }
  .inside { --stage-path-top:calc(var(--row-height) + var(--space-2)); padding:var(--space-2) var(--page-card-pad) var(--page-card-pad); }
  .inside:empty { padding:0; }
  /* Text goes under the held row, so the line above it must not fade over the row. */
  :global(.board-workspace-right:has([data-package-open]) > .stage-top-line::after) { display:none; }
  @media (max-width: 720px) {
    .row { flex-wrap:wrap; gap:0 var(--space-3); }
    .model { order:3; display:none; width:100%; margin-top:var(--space-1); }
    .open .model { display:flex; }
    .inside { --stage-path-strip-top:var(--row-height); --stage-path-gutter:var(--page-card-pad); --stage-label-indent:0px; --stage-path-ground:linear-gradient(var(--page-card-fill), var(--page-card-fill)), var(--surface-1); }
  }
  @media (prefers-reduced-motion: reduce) { .model, .chevron { transition:none; } }
</style>
