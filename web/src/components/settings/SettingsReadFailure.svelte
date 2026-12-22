<script lang="ts">
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import SettingsRow from "./SettingsRow.svelte";

  /* The one row that a failed read shows: what failed, why, and Retry. The button goes away
     while the read runs again. So the focus waits on the nearest part of the page that stays
     (`data-settings-focus`), and comes back to Retry if the read fails once more. */
  let { title, error, disabled = false, onRetry }: { title: string; error: unknown; disabled?: boolean; onRetry: () => void } = $props();
  const reason = $derived.by(() => {
    const message = errorMessage(error);
    // The client's own word for a request that got no answer at all.
    return message === "network error" ? "The server did not answer." : message;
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
