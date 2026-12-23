<script lang="ts">
  import { setQueryClientContext, type QueryClient } from "@tanstack/svelte-query";
  import { untrack } from "svelte";
  import ConversationHistoryPicker from "../../src/components/conversation/ConversationHistoryPicker.svelte";

  let { client }: { client: QueryClient } = $props();
  untrack(() => setQueryClientContext(client));
</script>

<ConversationHistoryPicker owner={{ kind: "ticket", id: "t" }} label="Past conversations" conversationExists />
