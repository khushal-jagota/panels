<script lang="ts">
  import type { TicketDetail } from "../lib/types";
  import { holderFromValue, reviewerLabel, holderOptionsFor, holderValue } from "../lib/ceilingHolder";
  import { linkLabels } from "../lib/markdownLinks";
  import ReviewMovePopover from "./ReviewMovePopover.svelte";
  import ReviewerName from "./ReviewerName.svelte";
  import ListboxPicker, { type ListboxPickerController } from "./conversation/ListboxPicker.svelte";

  let { stage, stageLabel, detail, pending, save }: {
    stage: string;
    stageLabel: string;
    detail: TicketDetail;
    pending: boolean;
    save: (body: Record<string,unknown>) => Promise<unknown>;
  } = $props();

  let picker = $state<ListboxPickerController>(null!);
  let saving = $state(false);
  const manager = $derived(detail.manager_id ? {id:detail.manager_id, title:detail.manager_title || "Manager"} : null);
  const reviewer = $derived(detail.stage_reviewers?.[stage]);
  const name = $derived(reviewer ? reviewerLabel(reviewer) : "None");
  const selected = $derived(reviewer ? holderValue(reviewer) : "none");
  const items = $derived([
    {value:"none",name:"None"},
    ...holderOptionsFor(manager).reverse().map(option=>({value:option.value,name:option.label}))
  ]);
  const managerTitle = (value:string) => value === manager?.id ? linkLabels(manager.title) : undefined;
  let original: TicketDetail["stage_reviewers"];
  async function choose(value:string) {
    picker.close();
    if (saving || selected === value) return;
    saving=true;
    try {
      await save({stage_reviewers:{[stage]:value==="none" ? null : holderFromValue(value)},expected_stage_reviewers:original});
    } catch { /* The Ticket shows the server error beside its heading. */ }
    finally { saving=false; }
  }
</script>

{#if reviewer !== undefined}
  <div class="stage-reviewer">
    {#if pending}<ReviewMovePopover {stage} {stageLabel} {detail} {save} />{:else}
    <ListboxPicker {items} selectedValue={selected} bind:controller={picker} chevron="none" disabled={saving}
      align="right" below label={stageLabel+" · Reviewer "+name} listLabel="Reviewer"
      triggerAttributes={{"data-reviewer-heading":stage,title:managerTitle(selected)}}
      panelAttributes={{"data-ceiling-picker-panel":""}}
      optionAttributes={(choice)=>({"data-scope-holder":choice.value,title:managerTitle(choice.value)})}
      onOpen={()=>{original=detail.stage_reviewers}} onChoose={choose}>
      {#snippet triggerContent()}<span class="label">Reviewer</span>{#if reviewer}<ReviewerName value={selected} {name} close />{:else}{name}{/if}{/snippet}
      {#snippet optionContent(choice)}<ReviewerName value={choice.value} name={choice.name} />{/snippet}
    </ListboxPicker>
    {/if}
  </div>
{/if}

<style>
  /* A Ticket step and the Review card use this one key. */
  .stage-reviewer { display:flex; flex:none; }
  .stage-reviewer :global(:is(.listbox-picker-trigger,.reviewer-key)) {
    font:var(--cv-weight-body) var(--cv-type-control)/var(--cv-leading-control) var(--cv-font); gap:var(--cv-s2); padding:0 var(--list-pad,var(--cv-s3)) 0 var(--cv-s3);
    color:var(--cv-narration-ink); border:0; border-radius:var(--cv-r-lg); transition:background-color var(--cv-dur-fast) var(--cv-ease-out),color var(--cv-dur-fast) var(--cv-ease-out);
  }
  .stage-reviewer :global(:is(.listbox-picker-trigger,.reviewer-key) .label) { color:var(--cv-system-ink); }
  .stage-reviewer :global(:is(.listbox-picker-trigger,.reviewer-key):is(:hover,.is-open,:active)) { background:var(--control-approver-fill-hover); color:var(--control-lit-ink); }
  .stage-reviewer :global(:is(.listbox-picker-trigger,.reviewer-key):is(:hover,.is-open,:active) .label) { color:color-mix(in srgb,var(--control-lit-ink) 78%,transparent); }
  .stage-reviewer :global(:is(.listbox-picker-trigger,.reviewer-key):active) { background:color-mix(in srgb,var(--control-approver-fill-hover) 84%,black); }
</style>
