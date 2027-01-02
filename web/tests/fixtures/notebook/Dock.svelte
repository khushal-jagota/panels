<script lang="ts">
  import { QueryClientProvider } from "@tanstack/svelte-query";
  import StageBottomCard from "../../../src/components/stage/StageBottomCard.svelte";
  import { queryClient } from "../../../src/lib/queryClient";
  let { place, settingsSection }: { place: string; settingsSection: "appearance" | null } = $props();
</script>
<QueryClientProvider client={queryClient}>
  <StageBottomCard {place} {settingsSection} reviewCount={0} onReview={false} selectReview={() => {}} pages={{ docs: "#/docs" }} />
</QueryClientProvider>
