<script lang="ts">
  import type { Snippet } from "svelte";
  import type { PackageSummary } from "../../../../server/packages/contracts";
  import { linkLabels } from "../../lib/markdownLinks";
  import { lightsOnChange } from "../../lib/packages/lightsOnChange";
  import { packageLook } from "../../lib/packages/look";
  import OfficialMark from "./OfficialMark.svelte";
  import PackagePicture from "./PackagePicture.svelte";

  let { id, entry, official = false, added = false, action, error = null }: {
    id: string;
    entry: Pick<PackageSummary, "title" | "line" | "avatar" | "colour">;
    official?: boolean;
    added?: boolean;
    action: Snippet;
    error?: string | null;
  } = $props();
</script>

<header class="package-head">
  <PackagePicture {id} kind="page" look={packageLook(entry)} {added} />
  <div class="title-row">
    <h1><span data-page-title>{linkLabels(entry.title)}</span>{#if official}<OfficialMark />{/if}</h1>
    {@render action()}
  </div>
  {#if error}<p class="problem" role="alert">{error}</p>{/if}
  <p class="line"><span {@attach lightsOnChange(() => entry.line)}>{linkLabels(entry.line)}</span></p>
</header>

<style>
  .package-head { --picture-height:188px; }
  .title-row { display:flex; align-items:center; gap:var(--space-4); min-height:34px; margin-top:var(--space-5); }
  h1 { --mark-size:20px; display:flex; align-items:center; gap:var(--space-2); flex:1; min-width:0; margin:0; font-family:var(--font-ui); font-size:var(--type-page-title); font-weight:var(--weight-page-title); letter-spacing:var(--tracking-page-title); line-height:1.25; color:var(--tone-strong); }
  h1 span { min-width:0; overflow-wrap:anywhere; }
  .line { margin:var(--space-1) 0 0; max-width:62ch; font-size:var(--type-body); line-height:var(--leading-body); color:var(--tone-secondary); overflow-wrap:anywhere; }
  .problem { margin:var(--space-1) 0 0; font-size:var(--type-small); line-height:1.45; color:var(--accent-error); text-align:right; overflow-wrap:anywhere; }
</style>
