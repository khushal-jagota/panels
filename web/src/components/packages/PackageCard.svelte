<script lang="ts">
  import type { Snippet } from "svelte";
  import type { PackageSummary } from "../../../../server/packages/contracts";
  import { linkLabels } from "../../lib/markdownLinks";
  import { packageLook } from "../../lib/packages/look";
  import OfficialMark from "./OfficialMark.svelte";
  import PackagePicture from "./PackagePicture.svelte";

  /* The card of a package. It needs nothing around it, so each place that shows packages uses it. */
  let { id, entry, href, official = false, added = false, action, error = null, inChat = false }: {
    id: string;
    entry: Pick<PackageSummary, "title" | "line" | "avatar" | "colour">;
    href: string;
    official?: boolean;
    added?: boolean;
    action?: Snippet;
    /** Why the action failed. */
    error?: string | null;
    inChat?: boolean;
  } = $props();
</script>

<article class="package-card" class:in-chat={inChat} data-package={id} data-avatar-gaze>
  <a class="open" {href} aria-label={`Look inside ${linkLabels(entry.title)}`}></a>
  <PackagePicture {id} kind="card" look={packageLook(entry)} {added} />
  <div class="text">
    <div class="head">
      <h3 class="name">{linkLabels(entry.title)}</h3>
      {#if official}<OfficialMark />{/if}
      {#if action}<span class="action">{@render action()}</span>{/if}
    </div>
    {#if error}<p class="problem" role="alert">{error}</p>{/if}
    <p class="line">{linkLabels(entry.line)}</p>
  </div>
</article>

<style>
  .package-card { --picture-height:116px; position:relative; min-width:0; display:flex; flex-direction:column; border-radius:var(--page-card-radius); background:var(--page-card-fill); box-shadow:var(--page-card-lift); overflow:clip; }
  .open { position:absolute; inset:0; z-index:1; border-radius:inherit; --focus-offset:calc(-1 * var(--focus-width)); }
  .package-card > :global(.picture) { flex:none; border-radius:var(--page-card-radius) var(--page-card-radius) 0 0; }
  .text { flex:1; padding:10px 10px 14px 14px; }
  .head { display:flex; align-items:center; gap:5px; min-height:var(--button-height); }
  .name { min-width:0; margin:0; font-family:var(--font-ui); font-size:var(--type-page-section); font-weight:var(--weight-page-section); line-height:1.3; color:var(--tone-strong); overflow-wrap:anywhere; }
  .action { position:relative; z-index:2; display:inline-flex; flex:none; margin-left:auto; }
  .line { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; line-clamp:2; overflow:hidden; margin:2px 8px 0 0; font-size:var(--type-row); line-height:1.45; color:var(--tone-secondary); overflow-wrap:anywhere; text-wrap:pretty; }
  .problem { margin:var(--space-1) 4px var(--space-2) 0; font-size:var(--type-small); line-height:1.45; color:var(--accent-error); overflow-wrap:anywhere; }
  .in-chat { --picture-height:132px; width:300px; max-width:100%; border-radius:18px; background:var(--cv-bubble); box-shadow:none; }
  .in-chat > :global(.picture) { border-radius:18px 18px 0 0; }
</style>
