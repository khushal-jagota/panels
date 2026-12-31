<script lang="ts">
  import { createQuery } from "@tanstack/svelte-query";
  import { PlannerFetchError } from "../../lib/api";
  import { queries } from "../../lib/queryCatalogue";
  import { workspaceAddress } from "../../lib/workspaceAddress";
  import ConversationItem from "./items/ConversationItem.svelte";

  let { managerId, title }: { managerId: string; title: string } = $props();

  const manager = createQuery(() => ({ ...queries.managerTitle(managerId), retry: false }));
  let deleted = $derived(manager.error instanceof PlannerFetchError && manager.error.status === 404);
  let name = $derived(deleted ? title : manager.data?.title ?? title);
</script>

<ConversationItem icon="agent" label={deleted ? "Manager deleted" : "Manager created"} preview={name}
  href={deleted ? null : workspaceAddress({ kind: "manager", id: managerId })} data-conversation-row="manager_created" />
