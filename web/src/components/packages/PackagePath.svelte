<script lang="ts">
  import { untrack } from "svelte";
  import { scrollerOf } from "../../lib/scroller";
  import { EVERY_STAGE } from "../../lib/settings/workflowEdits";
  import { wideLayout } from "../../lib/stage/frame.svelte";
  import type { WorkerTypeRecordStage } from "../../lib/types";
  import MarkdownBlock from "../MarkdownBlock.svelte";
  import ReadStage from "../settings/workerType/ReadStage.svelte";
  import StagePath from "../settings/workerType/StagePath.svelte";
  import StageParts from "../settings/workerType/StageParts.svelte";
  import StageRail from "../settings/workerType/StageRail.svelte";

  /* The stages of a type, or the instructions of the Manager. Both open in the same path. */
  let { stages, guidance = "", texts }: {
    stages: readonly WorkerTypeRecordStage[];
    guidance?: string;
    /** The instructions, as titles with text, in place of the stages. */
    texts?: readonly { title: string; text: string }[];
  } = $props();
  const shown = $derived(texts ? texts.map(({ title }, index): WorkerTypeRecordStage => ({ id: `text-${index}`, label: title, gating_field: null, is_terminal: false, ownership_mode: null })) : stages);
  let chosen = $state(untrack(() => shown[0]?.id ?? EVERY_STAGE));
  const across = $derived(!texts && guidance.trim() !== "");
  const selected = $derived(chosen === EVERY_STAGE ? (across ? chosen : shown[0]?.id ?? EVERY_STAGE) : shown.some(({ id }) => id === chosen) ? chosen : shown[0]?.id ?? EVERY_STAGE);
  const indexOf = (id: string): number => shown.findIndex((stage) => stage.id === id);
  let path = $state<HTMLElement>();

  function open(id: string): void {
    chosen = id;
    // The start of the new stage must be on the screen.
    const section = path?.closest<HTMLElement>("[data-package-section]");
    const scroller = section && scrollerOf(section);
    if (!section || !scroller) return;
    const above = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (above < 0) scroller.scrollTo({ top: scroller.scrollTop + above, behavior: calm ? "auto" : "smooth" });
  }
</script>

<StagePath {selected} {indexOf} sideways={!wideLayout.current} bind:element={path}>
  {#snippet rail()}
    <StageRail stages={shown} {selected} sideways={!wideLayout.current} label={texts ? "Instructions" : "Stages"} {across} numbered={!texts} onSelect={open} />
  {/snippet}
  {#snippet stage(id)}
    {@const index = indexOf(id)}
    {#if texts}
      {#snippet text()}<div class="stage-text"><MarkdownBlock text={texts[index]?.text ?? ""} quiet="" /></div>{/snippet}
      <StageParts name={texts[index]?.title} guidanceTitle={null} guidance={text} />
    {:else}
      <ReadStage stage={shown[index]} guidance={(id === EVERY_STAGE ? guidance : shown[index]?.instructions) ?? ""} />
    {/if}
  {/snippet}
</StagePath>
