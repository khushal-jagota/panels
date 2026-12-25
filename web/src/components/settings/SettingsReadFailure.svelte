<script lang="ts">
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import SettingsRow from "./SettingsRow.svelte";

  // Retry goes away while the read runs, so the focus waits on the nearest part that stays (`data-settings-focus`).
  let { title, error, disabled = false, onRetry }: { title: string; error: unknown; disabled?: boolean; onRetry: () => void } = $props();
  const reason = $derived.by(() => {
    const message = errorMessage(error);
    // The client's own word for a request that got no answer at all.
    if (message === "network error") return "The server did not answer.";
    return /^(HTTP \d+|Internal Server Error|invalid JSON in response)$/.test(message) ? "Regular Staff could not read this. Try again." : message;
  });
  let holder: HTMLElement;
  const region = () => holder.closest<HTMLElement>("[data-settings-focus]");

  function retry(): void {
    if (holder.contains(document.activeElement)) region()?.focus({ preventScroll: true });
    onRetry();
  }
  $effect(() => {
    if (!disabled && document.activeElement === region()) holder.querySelector("button")?.focus({ preventScroll: true });
  });
</script>

<SettingsRow label={title} description={reason} rowId="read-failure" role="alert">
  {#snippet control()}<span bind:this={holder}><Button {disabled} onclick={retry}>Retry</Button></span>{/snippet}
</SettingsRow>
