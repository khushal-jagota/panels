<script lang="ts">
  import type { Snippet } from "svelte";
  import { linkLabels } from "../../lib/markdownLinks";
  import Fold from "./Fold.svelte";

  /* One line of a card, in the measure of a conversation item. With `children` it opens in place. */
  let { icon, label, preview = null, wholePreview = false, accent = false, card = false, open = $bindable(false), children }: {
    icon: Snippet;
    label: string;
    preview?: string | null;
    /** The preview takes more lines, because each word of it counts. */
    wholePreview?: boolean;
    accent?: boolean;
    /** It is a whole card, not a line in one. */
    card?: boolean;
    open?: boolean;
    children?: Snippet;
  } = $props();
  const id = $props.id();
</script>

{#snippet line()}
  <span class="icon">{@render icon()}</span><span class="words" class:whole={wholePreview}><span class="label" class:accent>{linkLabels(label)}</span>
  {#if preview}<span class="preview" title={linkLabels(preview)}>{linkLabels(preview)}</span>{/if}</span>
{/snippet}

<div class="card-row" class:page-card-inset={card} class:open={open && children}>
  {#if children}
    <button type="button" class="card-line disclosure-row" aria-expanded={open} aria-controls={id} onclick={() => { open = !open; }}>{@render line()}</button>
    <Fold {open} {id}><div class="inside">{@render children()}</div></Fold>
  {:else}<div class="card-line" role="status" tabindex="-1">{@render line()}</div>{/if}
</div>

<style>
  .card-row { margin:0 calc(var(--cv-s2) * -1); border-radius:var(--cv-r-lg); overflow-wrap:anywhere; transition:margin var(--cv-dur-expand) var(--cv-ease-out), background-color var(--cv-dur-expand) var(--cv-ease-out), box-shadow var(--cv-dur-expand) var(--cv-ease-out); }
  .card-row:is(.open, .page-card-inset) { background:var(--cv-list-card); box-shadow:var(--page-card-lift); }
  .card-line { position:relative; display:flex; align-items:center; gap:var(--cv-s2); box-sizing:border-box; width:100%; min-width:0; min-height:32px; padding:0 var(--cv-s2); border:0; border-radius:var(--cv-r-lg); background:none; color:var(--cv-t3); font:var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font); text-align:start; }
  button.card-line { cursor:pointer; }
  .page-card-inset > .card-line { width:calc(100% + 2 * var(--page-card-pad)); min-height:0; margin:calc(-1 * var(--page-card-pad)) calc(-1 * var(--page-card-pad)) 0; padding:var(--page-card-pad) var(--page-card-pad) var(--cv-s2); }
  .page-card-inset:not(.open) > .card-line { margin-bottom:calc(-1 * var(--page-card-pad)); padding-bottom:var(--page-card-pad); }
  .page-card-inset .inside { padding:0; }
  .card-line:focus:not(:focus-visible) { outline:none; }
  .icon { flex:none; display:grid; place-items:center; width:var(--cv-mark-slot); height:var(--cv-mark-slot); }
  .label { flex:0 1 auto; min-width:0; color:var(--cv-narration-ink); }
  .label:has(+ .preview) { flex-shrink:0; max-width:70%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .label.accent { color:var(--cv-accent); }
  .preview { flex:0 1 auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--cv-system-ink); }
  .words { display:contents; }
  .words.whole { display:flex; flex-wrap:wrap; gap:0 var(--cv-s2); min-width:0; padding-block:var(--cv-s1); }
  .whole .preview { overflow:visible; white-space:normal; }
  .inside { display:grid; gap:var(--cv-s3); padding:var(--cv-s2) var(--cv-s4) var(--cv-s4) calc(var(--cv-mark-slot) + var(--cv-s4)); color:var(--cv-t3); font:var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font); white-space:pre-line; }
  @media (max-width:720px) { button.card-line { min-height:40px; } }
  @media (prefers-reduced-motion:reduce) { .card-row { transition:none; } }
</style>
