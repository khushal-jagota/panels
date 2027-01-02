<script lang="ts">
  import { createQuery } from "../../lib/createQuery";
  import { queries } from "../../lib/queryCatalogue";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import ConversationItem from "../conversation/items/ConversationItem.svelte";
  import PackageCard from "./PackageCard.svelte";
  import PackageState from "./PackageState.svelte";

  /* The package that the Manager in this chat drafted. It shows the draft of now. */
  let { managerId, title }: { managerId: string; title: string } = $props();
  const read = createQuery(() => ({ ...queries.managerPackage(managerId), retry: false }));
  const draft = $derived(read.data?.draft);
  const published = $derived(read.data?.published?.revision === read.data?.draft_revision);
</script>

{#snippet card()}
  {#if draft}
    <div class="cv-item-form">
      <PackageCard id={`draft-${managerId}`} entry={draft} href={workspaceAddress({ kind: "manager", id: managerId, page: "package" })} inChat>
        {#snippet action()}{#if published}<PackageState word="Published" />{:else}<span class="draft">Draft</span>{/if}{/snippet}
      </PackageCard>
    </div>
  {/if}
{/snippet}

<ConversationItem icon="background" label="Copy for others" preview={draft?.title ?? title} details={draft ? card : undefined} data-conversation-row="package_drafted" />

<style>
  .draft { padding-right:4px; font-size:var(--type-small); color:var(--tone-tertiary); }
</style>
