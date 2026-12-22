<script lang="ts">
  import { linkLabels } from "../../lib/markdownLinks";
  import type { Snippet } from "svelte";
  import PageLine from "../pageHeader/PageLine.svelte";
  import "./settings.css";

  /* The frame of every Settings page: the top line ("Settings", or "Settings · Staff" on a
     detail page), the title row with the page's own actions, the line under the title, then
     the page. A phone shows a back button instead of the place. */
  let { title, parent, head, actions, meta, sub, children }: {
    title: string;
    /** The list page a detail page belongs to. */
    parent?: { label: string; href: string };
    /** Stands in place of the title row, and the page then has its own title. */
    head?: Snippet;
    actions?: Snippet;
    meta?: Snippet;
    /** The line under the title, such as Usage's tabs. */
    sub?: Snippet;
    children: Snippet;
  } = $props();
  let back = $derived(parent ?? { label: "Settings", href: "#/settings" });
</script>

<div class="settings-page" tabindex="-1" data-settings-page data-settings-focus>
  <a class="button button--ghost settings-page-back" href={back.href}>
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" /></svg>{linkLabels(back.label)}
  </a>
  <div class="settings-page-line"><PageLine facts={parent ? ["Settings", head ? parent : parent.label] : ["Settings"]} /></div>
  {#if head}{@render head()}{:else}
  <div class="settings-page-head">
    <div class="settings-page-title-row">
      <h1 data-page-title>{linkLabels(title)}</h1>
      {#if actions}<div class="settings-page-actions">{@render actions()}</div>{/if}
    </div>
    {#if meta}<div class="settings-page-meta">{@render meta()}</div>{/if}
    {#if sub}<div class="settings-page-sub">{@render sub()}</div>{/if}
  </div>
  {/if}
  {@render children()}
</div>

<style>
  .settings-page { max-width:var(--page-measure); margin:0 auto; padding:var(--page-top) 0 var(--space-page-tail); animation:settings-page-in var(--motion-base) var(--motion-ease); }
  .settings-page:focus { outline:0; }
  @keyframes settings-page-in { from { opacity:0; transform:translateY(var(--space-1)); } to { opacity:1; transform:none; } }
  .settings-page-head { margin-bottom:var(--page-body-gap); }
  .settings-page-title-row { display:flex; align-items:center; justify-content:space-between; gap:var(--space-4); min-height:34px; }
  .settings-page-title-row h1 { margin:0; min-width:0; font-size:var(--type-page-title); font-weight:var(--weight-page-title); letter-spacing:var(--tracking-page-title); line-height:1.25; color:var(--tone-strong); }
  .settings-page-actions { display:flex; align-items:center; gap:var(--space-2); min-width:0; }
  .settings-page-meta { margin-top:var(--space-1); font-size:var(--type-small); line-height:1.55; color:var(--tone-tertiary); }
  .settings-page-sub { margin:var(--page-sub-gap) 0 0 calc(-1 * var(--button-pad-x)); }
  .settings-page-back { display:none; }
  .settings-page-back svg { width:var(--button-icon); height:var(--button-icon); }
  @media (max-width: 720px) {
    .settings-page-line { display:none; }
    .settings-page-back { display:inline-flex; margin-left:calc(-1 * var(--button-pad-x)); }
    .settings-page-title-row { margin-top:var(--space-3); flex-wrap:wrap; gap:var(--space-2) var(--space-4); }
    .settings-page-actions { flex-wrap:wrap; }
  }
  @media (prefers-reduced-motion: reduce) { .settings-page { animation:none; } }
</style>
