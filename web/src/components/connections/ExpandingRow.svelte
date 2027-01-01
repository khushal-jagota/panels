<script lang="ts">
  import { untrack, type Snippet } from "svelte";
  import { kept } from "../../lib/keptPage.svelte";
  import Fold from "./Fold.svelte";

  /* One row that opens in place. `end` stands beside the row's own press. */
  let { name, meta = "", icon, notice, end, inside = false, rowId, flash = false, children }: {
    name: string;
    meta?: string;
    icon?: Snippet;
    /** Stands after the meta, only while the row is closed. */
    notice?: Snippet;
    end?: Snippet;
    /** The row stands in another open row. */
    inside?: boolean;
    rowId: string;
    flash?: boolean;
    expansion?: { value: boolean };
    children: Snippet;
  } = $props();
  const id = $props.id();
  const open = kept(`row:${untrack(() => rowId)}`, false);
  export function collapse(): void { open.value = false; }
  export function expand(): void { open.value = true; }
</script>

<div class="expanding" class:open={open.value} class:inside data-connection-row={rowId}>
  <div class="head" class:flash>
    <button type="button" class="connection-row disclosure-row" class:with-meta={meta} class:noticed={notice && !open.value} aria-expanded={open.value} aria-controls={id} onclick={() => { open.value = !open.value; }}>
      {@render icon?.()}<span class="name">{name}</span>{#if meta}<span class="meta">{meta}</span>{/if}{#if !open.value}{@render notice?.()}{/if}
    </button>
    {@render end?.()}
  </div>
  <Fold open={open.value} {id}><div class="body">{@render children()}</div></Fold>
</div>

<style>
  .expanding { border-radius:var(--radius-lg); transition:background-color var(--motion-slow) var(--motion-ease), box-shadow var(--motion-slow) var(--motion-ease); }
  .expanding.open { background:var(--page-card-fill); box-shadow:var(--page-card-lift); }
  .head { display:flex; align-items:center; border-radius:var(--radius-lg); }
  .connection-row { position:relative; flex:1; display:flex; align-items:center; gap:9px; min-width:0; min-height:42px; padding:0 var(--space-4); border:0; border-radius:var(--radius-lg); background:none; color:var(--tone-primary); font-family:var(--font-ui); font-size:var(--type-body); text-align:start; cursor:pointer; }
  .name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  /* The name stays whole on a phone. The words after it get shorter. */
  .with-meta .name { flex:1 0 auto; max-width:65%; }
  .noticed .name { flex:1 0 auto; max-width:50%; }
  .connection-row .meta { min-width:0; }
  .meta { max-width:55%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:var(--type-small); color:var(--tone-tertiary); }
  .body { padding:var(--space-1) var(--space-4) var(--space-4); }
  .inside .connection-row { min-height:38px; padding:0 10px; font-size:var(--type-row); }
  .inside .body { padding:var(--space-1) 10px 10px; }
  .flash { animation:row-flash calc(var(--motion-slow) * 5) var(--motion-ease); }
  @keyframes row-flash { 0%, 30% { background:var(--cv-accent-wash); } }
  @media (prefers-reduced-motion:reduce) { .expanding { transition:none; } .flash { animation:none; } }
</style>
