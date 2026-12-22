<script lang="ts">
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import SettingsRow from "./SettingsRow.svelte";

  /* The one row that a failed read shows: what failed, why, and Retry. */
  let { title, error, disabled = false, onRetry }: { title: string; error: unknown; disabled?: boolean; onRetry: () => void } = $props();
  const reason = $derived.by(() => {
    const message = errorMessage(error);
    // The client's own word for a request that got no answer at all.
    return message === "network error" ? "The server did not answer." : message;
  });
</script>

<SettingsRow label={title} description={reason} rowId="read-failure">
  {#snippet control()}<Button {disabled} onclick={onRetry}>Retry</Button>{/snippet}
</SettingsRow>
