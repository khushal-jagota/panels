<script lang="ts">
  import { loadingRegion } from "../../lib/pageMove/pageBody.svelte";
  import type { Snippet } from "svelte";
  import { shownReadError } from "../../lib/connectionSign";
  import SettingsReadFailure from "./SettingsReadFailure.svelte";
  import SettingsSection from "./SettingsSection.svelte";

  let { error, hasData, onRetry, loadingText, failure = "Could not read this page.", rows = 3, switches = false, first = true, title, skeleton, children }: {
    error: unknown;
    hasData: boolean;
    onRetry: () => Promise<unknown>;
    loadingText: string;
    failure?: string;
    rows?: number;
    switches?: boolean;
    first?: boolean;
    title?: string;
    /** The shape of what comes, when it is not a card of rows. */
    skeleton?: Snippet;
    children: Snippet;
  } = $props();
  let retrying = $state(false);
  const shown = $derived(shownReadError(error, hasData));

  const progress = loadingRegion(() => !hasData && (!shown || retrying));

  async function retry(): Promise<void> {
    retrying = true;
    try { await onRetry(); } finally { retrying = false; }
  }
</script>

<div class="settings-read" tabindex="-1" data-settings-focus data-page-body-waiting={(!hasData && (!shown || retrying)) || progress.holding ? "" : undefined}>
  {#if shown && !retrying}
    <div class:settings-read-stale={hasData && first}>
      <SettingsSection {first} title={hasData ? undefined : title}><SettingsReadFailure title={failure} error={shown} onRetry={() => void retry()} /></SettingsSection>
    </div>
  {/if}
  {#if hasData && !progress.holding}
    {@render children()}
  {:else if !shown || retrying}
    {#if progress.visible}
    <span class="skeleton-status" role="status">{loadingText}</span>
    <div class="settings-skeleton" aria-hidden="true">
      {#if skeleton}{@render skeleton()}{:else}<SettingsSection {first} {title}>
        {#each Array.from({ length: rows }, (_, index) => index) as index (index)}
          <div class="settings-item settings-skeleton-row">
            <div class="settings-skeleton-label">
              <span class="settings-skeleton-line" style:width={`${22 + ((index * 17) % 25)}%`}></span>
              <span class="settings-skeleton-line settings-skeleton-line--description" style:width={`${42 + ((index * 23) % 26)}%`}></span>
            </div>
            {#if switches}<span class="settings-skeleton-switch"></span>{/if}
          </div>
        {/each}
      </SettingsSection>{/if}
    </div>
    {/if}
  {/if}
</div>

<style>
  .settings-read:focus { outline:0; }
  .settings-read-stale { margin-bottom:var(--page-block-gap); }
  .settings-skeleton { animation:settings-skeleton-in var(--skeleton-fade) var(--timing-ease) both; }
  .settings-skeleton-row { position:relative; display:flex; align-items:center; gap:var(--space-4); min-height:54px; padding:var(--space-3) var(--page-card-pad); }
  .settings-skeleton-row + .settings-skeleton-row::before { content:""; position:absolute; top:0; left:var(--page-card-pad); right:var(--page-card-pad); border-top:var(--border-hairline) solid var(--border-color); }
  .settings-skeleton-label { flex:1; min-width:0; }
  .settings-skeleton-line { display:block; height:10px; border-radius:var(--radius-sm); background:var(--skeleton-line); }
  .settings-skeleton-line--description { height:8px; margin-top:var(--space-2); }
  .settings-skeleton-switch { flex:none; width:34px; height:20px; border-radius:var(--radius-pill); background:var(--skeleton-line); }
  @keyframes settings-skeleton-in { from { opacity:0; } }
  @media (prefers-reduced-motion: reduce) { .settings-skeleton { animation:none; } }
</style>
