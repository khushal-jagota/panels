<script lang="ts">
  import LinkedText from "../LinkedText.svelte";
  import { linkLabels } from "../../lib/markdownLinks";
  import type { Snippet } from "svelte";

  /* One Settings row on a section's card: an optional icon or avatar, the label and description,
     then the value or the control on the right. The line above a row starts at its label.
     A row with `href` is a link with a chevron. A row with `openHref` is a link too, and its
     controls stand above that link. `rowId` names the row for a test.
     A `danger` row names a setting that removes a safeguard: its title is in the error color. */
  let { label, tag, tagDetail, description, value, actions, control, lead, leadSize = "icon", after, error = null, href, openHref, rowId, role, stack = false, danger = false }: {
    label: string;
    tag?: string;
    tagDetail?: string;
    description?: string | Snippet;
    value?: { text?: string; quiet?: string; detail?: string | null; failed?: boolean };
    actions?: Snippet;
    control?: Snippet;
    lead?: Snippet;
    leadSize?: "icon" | "avatar";
    after?: Snippet;
    error?: string | null;
    href?: string;
    openHref?: string;
    rowId?: string;
    role?: "alert";
    stack?: boolean;
    danger?: boolean;
  } = $props();
  const stackedValue = $derived(value !== undefined && "detail" in value);
</script>

{#snippet body()}
  {#if openHref}<a class="settings-row-open" href={openHref} aria-label={`Open ${linkLabels(label)}`}></a>{/if}
  {#if lead}<span class="settings-row-lead">{@render lead()}</span>{/if}
  <div class="settings-row-label">
    <div class="settings-row-title" class:settings-row-title--danger={danger}>{linkLabels(label)}{#if tag}<span class="settings-row-tag">{tag}</span>{/if}{#if tagDetail}<span class="settings-row-tag settings-row-tag-detail" title={tagDetail}>{tagDetail}</span>{/if}</div>
    {#if typeof description === "string"}<div class="settings-row-description">{#if href}{linkLabels(description)}{:else}<LinkedText text={description} standalone />{/if}</div>
    {:else if description}<div class="settings-row-description">{@render description()}</div>{/if}
  </div>
  {#if value}
    <div class="settings-row-value">
      {value.text ?? ""}{#if value.quiet}{" "}<span class="settings-row-quiet">{value.quiet}</span>{/if}
      {#if value.detail}<div class="settings-row-detail" class:settings-row-detail--failed={value.failed}>{value.detail}</div>{/if}
    </div>
  {/if}
  {#if actions}<div class="settings-row-actions">{@render actions()}</div>{/if}
  {#if control}<div class="settings-row-control">{@render control()}</div>{/if}
  {#if href}<svg class="settings-row-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5.5 6.5 6.5L9 18.5" /></svg>{/if}
{/snippet}

<div class="settings-item" class:settings-item--lead={lead} class:settings-item--avatar={lead && leadSize === "avatar"} data-settings-row={rowId} {role}>
  {#if href}
    <a class="settings-row settings-row--link" class:settings-row--value={stackedValue} {href}>{@render body()}</a>
  {:else}
    <div class="settings-row" class:settings-row--open={openHref} class:settings-row--stack={stack} class:settings-row--value={stackedValue}>{@render body()}</div>
  {/if}
  {#if error}<div class="settings-row-error" role="alert">{error}</div>{/if}
  {#if after}<div class="settings-after">{@render after()}</div>{/if}
</div>

<style>
  .settings-row-title:has(.settings-row-tag) { flex-wrap:wrap; }
  /* A flow root, so that the space under a last row's error stays in the card. */
  .settings-item { display:flow-root; position:relative; --settings-lead-size:24px; --settings-lead:0px; }
  .settings-item--avatar { --settings-lead-size:32px; }
  .settings-item--lead { --settings-lead:calc(var(--settings-lead-size) + var(--space-4)); }
  :global(.settings-item) + .settings-item::before { content:""; position:absolute; top:0; left:calc(var(--page-card-pad) + var(--settings-lead)); right:var(--page-card-pad); border-top:var(--border-hairline) solid var(--border-color); pointer-events:none; }
  .settings-row { position:relative; display:flex; align-items:center; gap:var(--space-4); min-height:54px; padding:var(--space-3) var(--page-card-pad); color:inherit; text-decoration:none; }
  .settings-row--link, .settings-row-open { --focus-offset:calc(-1 * var(--focus-width)); cursor:pointer; transition:background var(--motion-fast) var(--motion-ease); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .settings-row--link:hover, .settings-row-open:hover { background:var(--wash-context); } }
  .settings-row--link:focus-visible, .settings-row-open:focus-visible { border-radius:var(--page-card-radius); }
  .settings-row-open { position:absolute; inset:0; }
  .settings-row--open > :not(.settings-row-open, .settings-row-actions, .settings-row-control) { position:relative; pointer-events:none; }
  .settings-row--open :is(.settings-row-actions, .settings-row-control) { position:relative; z-index:1; }
  .settings-row-lead { flex:none; display:grid; place-items:center; width:var(--settings-lead-size); color:var(--tone-tertiary); }
  .settings-row-lead :global(svg) { width:18px; height:18px; }
  .settings-row-label { flex:1; min-width:0; }
  .settings-row-title { display:flex; align-items:baseline; gap:var(--space-2); font-size:var(--type-body); line-height:1.4; color:var(--tone-primary); overflow-wrap:anywhere; }
  .settings-row-title--danger { color:var(--accent-error); }
  .settings-row-tag { color:var(--tone-tertiary); font-size:var(--type-small); font-weight:var(--weight-small); }
  /* On a narrow screen the detail goes below the name, where more of it can be read. */
  .settings-row-title:has(.settings-row-tag-detail) { row-gap:0; }
  .settings-row-tag-detail { min-width:0; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .settings-row-description { margin-top:2px; max-width:62ch; font-size:var(--type-small); line-height:1.45; color:var(--tone-tertiary); overflow-wrap:anywhere; text-wrap:pretty; }
  .settings-row-value { flex:0 1 auto; max-width:60%; color:var(--tone-secondary); font-size:var(--type-row); font-variant-numeric:tabular-nums; text-align:right; overflow-wrap:anywhere; }
  .settings-row-quiet { color:var(--tone-tertiary); }
  .settings-row--value .settings-row-value { max-width:49%; line-height:1.4; }
  .settings-row-detail { margin-top:2px; font-size:var(--type-small); line-height:1.45; color:var(--tone-tertiary); }
  .settings-row-detail--failed { color:var(--accent-error); }
  .settings-row-control { flex:none; display:flex; align-items:center; justify-content:flex-end; gap:var(--space-2); max-width:100%; min-width:0; }
  .settings-row-control:has(> :global(.button--ghost:last-child)) { margin-right:calc(-1 * var(--button-pad-x)); }
  .settings-row-control:has(> :global(:is(.page-actions, .settings-menu-slot))) { margin-right:-7px; }
  .settings-row-actions { flex:none; display:flex; align-items:center; gap:var(--space-2); }
  .settings-row-actions:not(:has(> :global(*))) { display:none; }
  .settings-row-actions + .settings-row-control { margin-left:calc(var(--space-2) - var(--space-4)); }
  .settings-row-control:has(> :global(.segmented:last-child)) { margin-right:-6px; }
  .settings-row-chevron { flex:none; width:14px; height:14px; margin-left:-6px; color:var(--tone-faint); transition:color var(--motion-fast) var(--motion-ease); }
  .settings-row--link:hover .settings-row-chevron { color:var(--tone-secondary); }
  .settings-row-error { margin:calc(-1 * var(--space-1)) var(--page-card-pad) var(--space-3) calc(var(--page-card-pad) + var(--settings-lead)); font-size:var(--type-small); line-height:1.45; color:var(--accent-error); overflow-wrap:anywhere; animation:settings-fade var(--motion-base) var(--motion-ease); }
  .settings-after { display:grid; gap:var(--space-2); padding:0 var(--page-card-pad) var(--space-4) calc(var(--page-card-pad) + var(--settings-lead)); animation:settings-fade var(--motion-base) var(--motion-ease); }
  .settings-after:not(:has(> *)) { display:none; }
  @keyframes settings-fade { from { opacity:0; } }
  @media (max-width: 720px) {
    .settings-row { gap:var(--space-3); }
    .settings-item--lead { --settings-lead:calc(var(--settings-lead-size) + var(--space-3)); }
    .settings-row:has(> .settings-row-actions) { flex-wrap:wrap; row-gap:var(--space-2); }
    .settings-row-actions { order:1; flex:1 0 100%; padding-left:var(--settings-lead); }
    .settings-row-actions + .settings-row-control { margin-left:0; }
    .settings-row--stack, .settings-row--value { flex-wrap:wrap; row-gap:var(--space-2); }
    .settings-row--stack .settings-row-label, .settings-row--value .settings-row-label { flex-basis:100%; }
    /* The icon stays beside the name, and the choice goes below both. */
    .settings-item--lead .settings-row--stack .settings-row-label { flex-basis:calc(100% - var(--settings-lead)); }
    .settings-item--lead .settings-row--stack .settings-row-lead { align-self:flex-start; }
    .settings-row--stack .settings-row-control { width:100%; margin:0; }
    .settings-row--stack .settings-row-control > :global(.segmented) { width:100%; }
    .settings-row--stack .settings-row-control :global(.segmented-option) { flex:1; }
    .settings-row--value { row-gap:var(--space-1); }
    .settings-row--value .settings-row-value { width:100%; max-width:none; font-size:var(--type-small); line-height:1.45; text-align:left; }
    .settings-row-detail { margin:0; }
  }
  @media (max-width: 319px) {
    /* Larger text: the value stands under the name. */
    .settings-row--link:has(> .settings-row-value) { flex-wrap:wrap; row-gap:0; }
    .settings-row--link:has(> .settings-row-value) .settings-row-label { flex-basis:calc(100% - var(--settings-lead) - 32px); }
    .settings-row--link > .settings-row-value { order:1; flex:1 0 100%; max-width:none; padding-left:var(--settings-lead); font-size:var(--type-small); text-align:left; }
  }
  @media (max-width: 265px) {
    .settings-row-title { flex-wrap:wrap; column-gap:var(--space-2); row-gap:0; }
    .settings-row--stack .settings-row-control :global(.segmented-option) { padding-inline:var(--space-1); }
  }
  @media (prefers-reduced-motion: reduce) {
    .settings-row--link, .settings-row-open, .settings-row-chevron { transition:none; }
    .settings-row-error, .settings-after { animation:none; }
  }
</style>
