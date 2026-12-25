<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { queries } from "../../lib/queryCatalogue";
  import ResourceState from "../ResourceState.svelte";
  import DraftStatus from "./DraftStatus.svelte";
  import EmailDraft from "./EmailDraft.svelte";

  /* The message of a proposal that the User sends. A new kind of message is one more branch here. */
  let { ticketId, draftId, settled = false }: { ticketId: string; draftId: string; settled?: boolean } = $props();
  const draft = createQuery(() => queries.draftProposal(ticketId, draftId));
  const content = $derived(draft.data?.content);
</script>

<ResourceState shape="block" error={draft.error} loading={draft.isLoading} hasData={!!content} loadingText="Loading the message...">
  {#if draft.data && content}
    {#if settled}<div class="settled"><DraftStatus view={draft.data} settled /></div>{/if}
    {#if content.kind === "email"}<EmailDraft {ticketId} {draftId} email={content} filesOpen={draft.data.state !== "sent" && draft.data.state !== "dropped"} />{/if}
  {/if}
</ResourceState>

<style>
  .settled { margin-bottom:var(--space-5); }
</style>
