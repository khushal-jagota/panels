<script lang="ts">
  /* All pages with one label. A label is a setting and no thing, so this screen has an address of its
     own and draws its own top line. The rows come with the lists. */
  import { untrack } from "svelte";
  import Button from "../../components/Button.svelte";
  import ErrorLine from "../../components/ErrorLine.svelte";
  import PageActionsMenu from "../../components/pageHeader/PageActionsMenu.svelte";
  import PageLine from "../../components/pageHeader/PageLine.svelte";
  import { createQuery } from "../createQuery";
  import { registerEscapeCloser } from "../keyboard/layer.svelte";
  import { isTextBox } from "../keyboard/shortcuts";
  import { linkEntries } from "../linkEntries";
  import { goBy, stepAt } from "../pageMove/steps";
  import { phonePlace } from "../pageMove/travel.svelte";
  import { labelAddress } from "./place";
  import { describeInNotebook } from "./queries";
  import TitleAlone from "./TitleAlone.svelte";

  let { id }: { id: string } = $props();
  const label = untrack(() => ({ kind: "label", id }));
  const described = createQuery(() => describeInNotebook(label));
  const leadsBack = stepAt(-1) !== null;
  let copyError = $state<Error | null>(null);
  $effect(() => registerEscapeCloser(() => {
    if (!leadsBack || phonePlace.layer || isTextBox(document.activeElement)) return false;
    goBy(-1);
    return true;
  }));
</script>

{#snippet back()}<Button variant="ghost" title="Back (Esc)" onclick={() => goBy(-1)}>
  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.8 3.8 5.6 8l4.2 4.2" /></svg>Back
</Button>{/snippet}
{#snippet controls()}<PageActionsMenu groups={[linkEntries(labelAddress(id), (failed) => { copyError = failed; })]} />{/snippet}

<PageLine mark={leadsBack && !phonePlace.on ? back : undefined} facts={[]} {controls} foldControls />
<div class="label-page" data-page-scroll>
  {#if described.error ?? copyError}<ErrorLine error={described.error ?? copyError} />{/if}
  {#if described.data?.is === "gone"}<p>This label is not here any more.</p>{:else}<TitleAlone {id} kind="label" />{/if}
</div>

<style>
  .label-page { padding-top:var(--page-top); }
  p { width:min(var(--page-measure), calc(100% - 2 * var(--space-5))); margin:0 auto; padding-block:var(--space-3); color:var(--tone-tertiary); font-size:var(--type-row); }
</style>
