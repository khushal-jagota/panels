<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { card_of_text } from "../../../server/tickets/logic/proposal_parts/contracts.ts";
  import { queries } from "../lib/queryCatalogue";
  import type { InlineEditDraft } from "../lib/inlineEditDraft";
  import Button from "./Button.svelte";
  import InlineEdit from "./InlineEdit.svelte";
  import PartsEdit from "./proposalCard/PartsEdit.svelte";
  import ProposalCard from "./proposalCard/ProposalCard.svelte";
  import DraftMessage from "./drafts/DraftMessage.svelte";
  import ResourceState from "./ResourceState.svelte";

  let { ticketId, name, value, editable, emptyText, approvalLabel, onSave, onSaveParts, draft }: {
    ticketId?: string;
    name: string;
    value?: string;
    editable: boolean;
    emptyText: string;
    approvalLabel?: string | null;
    onSave?: (raw: string, replaced: string) => Promise<unknown>;
    onSaveParts?: (raw: string, replaced: string) => Promise<unknown>;
    draft?: InlineEditDraft;
  } = $props();
  const field = createQuery(() => ({
    ...queries.workspaceTicketField(ticketId ?? "", name),
    enabled: ticketId !== undefined && value === undefined
  }));
  let body = $derived(value ?? field.data?.value);
  const card = $derived(value === undefined ? field.data?.card : undefined);
  const partsText = $derived(field.data?.editable_text ?? "");
  const editsParts = $derived(Boolean(card && !field.data?.draft && editable && onSaveParts && draft));
  const editing = $derived(editsParts && typeof draft?.value === "string");

  function edit(): void {
    if (!draft) return;
    draft.replaced = partsText;
    draft.value = partsText;
  }
</script>

{#if approvalLabel}
  <div class="field-line page-meta"><span>{approvalLabel}</span>
    {#if editsParts && !editing}<Button variant="ghost" data-edit-parts onclick={edit}>Edit</Button>{/if}
  </div>
{/if}
<ResourceState shape="block" error={value === undefined ? field.error : null} loading={field.isLoading}
  hasData={body !== undefined} loadingText="Loading field...">
  {#if body !== undefined}
    {#if ticketId && field.data?.draft}
      <DraftMessage {ticketId} draftId={field.data.draft} {card} settled />
    {:else if editing && draft && onSaveParts}
      <PartsEdit {draft} save={onSaveParts} />
    {:else if editable && onSave && !card}
      <div class="ticket-field-value">
        <InlineEdit value={body} {draft} markdown multiline placeholder="Value..." {onSave} />
      </div>
    {:else if body.trim()}
      {#key card && field.data?.revision}<ProposalCard card={card ?? card_of_text(body)} />{/key}
    {:else}
      <div class="quiet-line">{emptyText}</div>
    {/if}
  {/if}
</ResourceState>

<style>
  .field-line { display:flex; align-items:center; justify-content:space-between; gap:var(--space-2); min-height:var(--button-height); margin-bottom:var(--space-2); }
  .field-line:not(:has(> :nth-child(2))) { min-height:0; }
</style>
