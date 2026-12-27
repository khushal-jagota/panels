<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { card_of_text } from "../../../server/tickets/logic/proposal_parts/contracts.ts";
  import { shownAt, withPart, type PartPath } from "../lib/proposalCard/partEdit";
  import { queries } from "../lib/queryCatalogue";
  import type { InlineEditDraft } from "../lib/inlineEditDraft";
  import InlineEdit from "./InlineEdit.svelte";
  import ProposalCard from "./proposalCard/ProposalCard.svelte";
  import ResourceState from "./ResourceState.svelte";

  let { ticketId, name, value, editable, emptyText, approvalLabel, onSave, onSaveParts, draft, partDraft }: {
    ticketId?: string;
    name: string;
    value?: string;
    editable: boolean;
    emptyText: string;
    approvalLabel?: string | null;
    onSave?: (raw: string, replaced: string) => Promise<unknown>;
    onSaveParts?: (raw: string, replaced: string) => Promise<unknown>;
    draft?: InlineEditDraft;
    /** The draft of one part, by its place in the card. */
    partDraft?: (key: string) => InlineEditDraft;
  } = $props();
  const field = createQuery(() => ({
    ...queries.workspaceTicketField(ticketId ?? "", name),
    enabled: ticketId !== undefined && value === undefined
  }));
  let body = $derived(value ?? field.data?.value);
  const card = $derived(value === undefined ? field.data?.card : undefined);
  /** The words of an author's own HTML stand in a sealed frame, where nobody can edit them. */
  const editsParts = $derived(Boolean(card && !(card.design && "html" in card.design) && editable && onSaveParts && partDraft));

  let lastSave: Promise<unknown> = Promise.resolve();
  /** One save at a time, because each one replaces the text that the one before it left. */
  function savePart(path: PartPath, raw: string, replaced: string): Promise<unknown> {
    const save = lastSave.then(async () => {
      const { card, editable_text } = field.data ?? {};
      if (!card || editable_text === undefined || shownAt(card, path) !== replaced)
        throw new Error("This part changed since you started. Copy your words, then press Escape to see the new ones.");
      await onSaveParts!(withPart(card, editable_text, path, raw), editable_text);
    });
    lastSave = save.catch(() => undefined);
    return save;
  }
</script>

{#if approvalLabel}<div class="field-line page-meta">{approvalLabel}</div>{/if}
<ResourceState shape="block" error={value === undefined ? field.error : null} loading={field.isLoading}
  hasData={body !== undefined} loadingText="Loading field...">
  {#if body !== undefined}
    {#if editsParts && card && partDraft}
      <ProposalCard {card} edit={{ draft: partDraft, save: savePart }} />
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
  .field-line { margin-bottom:var(--space-2); }
</style>
