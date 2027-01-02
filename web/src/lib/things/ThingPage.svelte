<script lang="ts">
  /* The opened thing. Its view draws the thing, and this draws what is the same for each kind. */
  import { setContext, untrack } from "svelte";
  import type { TransitionConfig } from "svelte/transition";
  import Button from "../../components/Button.svelte";
  import ErrorLine from "../../components/ErrorLine.svelte";
  import LazyRegion from "../../components/LazyRegion.svelte";
  import ResourceState from "../../components/ResourceState.svelte";
  import FeltAvatar from "../../components/avatars/FeltAvatar.svelte";
  import PageActionsMenu from "../../components/pageHeader/PageActionsMenu.svelte";
  import PageLine from "../../components/pageHeader/PageLine.svelte";
  import { createQuery } from "../createQuery";
  import { registerEscapeCloser } from "../keyboard/layer.svelte";
  import { isTextBox } from "../keyboard/shortcuts";
  import { cachedImport } from "../lazyViews";
  import { linkLabels } from "../markdownLinks";
  import { timingProgress } from "../motion/timings";
  import { goBy } from "../pageMove/steps";
  import { phonePlace } from "../pageMove/travel.svelte";
  import type { ThingAddress, ThingKind } from "./contracts";
  import { openEntries } from "./open";
  import { screenOf, thingParts } from "./parts";
  import { THING_PLACE, type AddedByView, type ThingPlace } from "./place";
  import { wayBack } from "./wayBack.svelte";

  let { address }: { address: ThingAddress & { kind: ThingKind } } = $props();
  const parts = thingParts();
  // The page of another thing is another component.
  const thing = untrack(() => ({ kind: address.kind, id: address.id }));
  const screen = screenOf(thing.kind)!;
  const view = cachedImport(`thing:${thing.kind}`, screen.view);
  const described = createQuery(() => parts.describe(thing));
  const back = wayBack(() => address);

  let added = $state.raw<AddedByView | null>(null);
  // The next one can come before this one leaves. A teardown reads the old value of a state, so this is none.
  let latest: AddedByView | null = null;
  setContext<ThingPlace>(THING_PLACE, (next) => {
    added = latest = next;
    return () => { if (latest === next) added = latest = null; };
  });

  const gone = $derived(described.data?.is === "gone");
  let rightWanted = $state(false);
  const rightOpen = $derived(rightWanted && !gone);
  let version = $state<number | null>(null);
  function closeRight(): void { rightWanted = false; version = null; }

  let error = $state<unknown>(null);
  let puttingBack = $state(false);
  async function putBack(run: () => Promise<unknown>): Promise<void> {
    puttingBack = true; error = null;
    try { await run(); } catch (cause) { error = cause; } finally { puttingBack = false; }
  }

  const RIGHT_WIDTH = 320, LOW_UNDER = 600, LOW_SHARE = 46;
  let width = $state(1000);
  const low = $derived(width < LOW_UNDER);
  function grow(_place: Element): TransitionConfig {
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
    return { ...timingProgress("move"), ...still && { duration: 0 }, css: (at) => low ? `height:${at * LOW_SHARE}%` : `width:${at * RIGHT_WIDTH}px` };
  }

  $effect(() => registerEscapeCloser(() => {
    // Escape first leaves a text field, and a layer of the phone closes itself.
    if (phonePlace.layer || isTextBox(document.activeElement)) return false;
    if (rightOpen) { closeRight(); return true; }
    if (!back.leads) return false;
    goBy(-1);
    return true;
  }));
</script>

{#snippet backButton()}
  <Button variant="ghost" class="thing-back" data-thing-back aria-label={back.name ? `Back to ${linkLabels(back.name)}` : "Back"} title={back.name ? `Back to ${linkLabels(back.name)} (Esc)` : "Back (Esc)"} onclick={() => goBy(-1)}>
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.8 3.8 5.6 8l4.2 4.2" /></svg>
    {#if back.owner}<FeltAvatar owner={back.owner} size={24} role="still" />{/if}
    <span class="thing-back-name" class:thing-back-name--staff={back.owner}>{back.name ? linkLabels(back.name) : "Back"}</span>
  </Button>
{/snippet}

{#snippet controls()}
  {@render added?.controls?.()}
  {#if parts.right && !gone}<parts.right.button {thing} open={rightOpen} toggle={() => rightOpen ? closeRight() : (rightWanted = true)} />{/if}
  <PageActionsMenu groups={[...added?.menu ?? [], openEntries(thing, address.part, (failed) => { error = failed; })]} />
{/snippet}

<div class="thing-page" class:low data-thing-page={thing.kind} data-right-open={rightOpen && !low || undefined} bind:clientWidth={width}>
  <div class="thing-main">
    <PageLine mark={back.leads && !phonePlace.on ? backButton : undefined} facts={[]} {controls} foldControls />
    <div class="thing-scroll" data-page-scroll>
      {#if error}<div class="thing-words"><ErrorLine {error} /></div>{/if}
      {#if gone}
        <p class="thing-words" data-thing-gone>This {screen.name} is not here any more.</p>
      {:else}
        {#if described.data?.is === "in_bin"}
          {@const { putBack: run } = described.data}
          <p class="thing-words" data-thing-in-bin>This {screen.name} is in the Bin. <Button disabled={puttingBack} onclick={() => void putBack(run)}>Put back</Button></p>
        {/if}
        <!-- Nobody can type before the first answer, because the thing can be gone or in the Bin. The code of the view loads meanwhile. -->
        <ResourceState shape="document" error={described.error} loading={described.isPending} hasData={described.data !== undefined} loadingText="Loading...">
          <LazyRegion promise={view} shape="document">
            {#await view then { default: View }}
              <View id={thing.id} part={address.part} readOnly={described.data?.is === "in_bin" || version !== null} {version} />
            {:catch failed}<div class="thing-words"><ErrorLine error={failed} /></div>{/await}
          </LazyRegion>
        </ResourceState>
        {#if parts.below && described.data && !added?.noMessageBox}
          <div class="thing-below"><parts.below {address} /></div>
        {/if}
      {/if}
    </div>
  </div>
  {#if parts.right && rightOpen}
    <aside class="thing-right" transition:grow>
      <div><parts.right.panel {thing} {version} show={(next) => { version = next; }} close={closeRight} /></div>
    </aside>
  {/if}
</div>

<style>
  .thing-page { display:flex; height:100%; min-height:0; }
  .thing-main { display:flex; flex-direction:column; flex:1; min-width:0; min-height:0; }
  /* A view that fills the page takes flex:1. */
  .thing-scroll { display:flex; flex-direction:column; flex:1; min-height:0; overflow-x:hidden; overflow-y:auto; padding-top:var(--page-top); }
  .thing-words { width:min(var(--page-measure), calc(100% - 2 * var(--space-5))); margin:0 auto; padding-block:var(--space-3); color:var(--tone-tertiary); font-size:var(--type-row); }
  .thing-below { position:sticky; bottom:0; margin-top:auto; }
  .thing-right { position:relative; z-index:6; flex:none; width:320px; box-sizing:border-box; overflow:clip; border-left:1px solid var(--border-color); background:var(--surface-1); }
  .thing-right > div { width:319px; height:100%; }
  .low { flex-direction:column; }
  .low .thing-right { width:100%; height:46%; border-left:0; border-top:1px solid var(--border-color); }
  .low .thing-right > div { width:100%; }
  @media (min-width:721px) {
    /* The place on the right reaches the top of the panel, and the top line ends beside it. */
    :global(.board-workspace-right:has(> .destination-pane [data-thing-page]) > .stage-top-line) { transition:right var(--timing-move-duration) var(--timing-ease); }
    :global(.board-workspace-right:has([data-right-open]) > .stage-top-line) { right:320px; }
  }
  @media (max-width:720px) { .thing-main { padding-inline:var(--page-gutter); } .thing-scroll { margin-inline:calc(-1 * var(--page-gutter)); } }
  :global(.thing-back) { max-width:260px; margin-left:-10px; padding-inline:6px 10px; gap:var(--space-1); }
  /* The place cuts what stands over its edge, so it starts where the button does. */
  :global([data-top-line-place]:has([data-thing-back])) { margin-left:-10px; padding-left:10px; }
  .thing-back-name { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
  .thing-back-name--staff { font-weight:var(--weight-title); }
  @media (prefers-reduced-motion: reduce) { :global(.board-workspace-right:has([data-thing-page]) > .stage-top-line) { transition:none; } }
</style>
