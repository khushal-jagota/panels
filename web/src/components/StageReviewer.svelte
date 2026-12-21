<script lang="ts">
  import type { TicketDetail } from "../lib/types";
  import { holderFromValue, reviewerLabel, holderOptionsFor, holderValue } from "../lib/ceilingHolder";
  import ListboxPicker, { type ListboxPickerController } from "./conversation/ListboxPicker.svelte";

  let { stage, stageLabel, detail, pending, save }: {
    stage: string;
    stageLabel: string;
    detail: TicketDetail;
    pending: boolean;
    save: (body: Record<string,unknown>) => Promise<void>;
  } = $props();

  let picker = $state<ListboxPickerController>(null!);
  let saving = $state(false);
  const manager = $derived(detail.manager_id ? {id:detail.manager_id, title:detail.manager_title || "Manager"} : null);
  const reviewer = $derived(detail.stage_reviewers?.[stage]);
  const name = $derived(reviewer ? reviewerLabel(reviewer) : "None");
  const selected = $derived(reviewer ? holderValue(reviewer) : "none");
  const items = $derived([
    ...(pending ? [] : [{value:"none",name:"None"}]),
    ...holderOptionsFor(manager).reverse().map(option=>({value:option.value,name:option.label}))
  ]);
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
    <ListboxPicker {items} selectedValue={selected} bind:controller={picker} chevron="none" disabled={saving}
      align="right" below label={stageLabel+" · Reviewer "+name} listLabel="Reviewer"
      triggerAttributes={{"data-reviewer-heading":stage}}
      panelAttributes={{"data-ceiling-picker-panel":""}}
      optionAttributes={(choice)=>({"data-scope-holder":choice.value})}
      onOpen={()=>{original=detail.stage_reviewers}} onChoose={choose}>
      {#snippet triggerContent()}<span class="label">Reviewer</span>{name}{/snippet}
      {#snippet optionContent(choice)}{choice.name}{/snippet}
      {#snippet afterList()}{#if pending}<small>Only Approve can accept this proposal.</small>{/if}{/snippet}
    </ListboxPicker>
  </div>
{/if}

<style>
  .stage-reviewer { display:flex; flex:none; }
  .stage-reviewer :global(.listbox-picker-trigger) {
    font:var(--list-meta); gap:var(--cv-s1); padding:0 var(--list-pad) 0 var(--cv-s3);
    color:var(--cv-narration-ink); border:0; border-radius:var(--cv-r-lg); transition:background-color var(--list-fade),color var(--list-fade);
  }
  .label { color:var(--cv-system-ink); }
  .stage-reviewer :global(.listbox-picker-trigger:is(:hover,.is-open,:active)) { background:var(--control-approver-fill-hover); color:var(--control-lit-ink); }
  .stage-reviewer:has(:global(.listbox-picker-trigger:is(:hover,.is-open,:active))) .label { color:color-mix(in srgb,var(--control-lit-ink) 78%,transparent); }
  .stage-reviewer :global(.listbox-picker-trigger:active) { background:color-mix(in srgb,var(--control-approver-fill-hover) 84%,black); }
  small { display:block; padding:var(--space-2) var(--space-3); font:var(--list-meta); color:var(--cv-system-ink); }
</style>
