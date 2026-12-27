<script lang="ts">
  /* Says what the removal of an account does, and removes it. */
  import Button from "../Button.svelte";
  import ChoiceMenu from "../ChoiceMenu.svelte";
  import SettingsSheet from "./SettingsSheet.svelte";
  import { readAccountUse, removalLines, removeAccount, type AccountUse } from "../../lib/agentAccounts";
  import { errorMessage } from "../../lib/ui";

  let { onRemoved }: { onRemoved: () => void } = $props();
  let frame: SettingsSheet;
  let account = $state({ id: "", label: "" });
  let use = $state<AccountUse | null>(null);
  let newDefault = $state("");
  let busy = $state(false);
  let failure = $state<string | null>(null);
  const choosesDefault = $derived((use?.new_default_choices.length ?? 0) > 1);

  export function open(next: { id: string; label: string }): void {
    account = next;
    newDefault = "";
    frame.open();
    void read();
  }
  async function read(): Promise<void> {
    const { id } = account;
    use = null;
    failure = null;
    try {
      const found = await readAccountUse(id);
      if (account.id === id) use = found;
    } catch (error) {
      if (account.id === id) failure = errorMessage(error);
    }
  }
  async function remove(): Promise<void> {
    if (busy) return;
    busy = true;
    failure = null;
    try {
      await removeAccount(account.id, choosesDefault ? newDefault : null);
      await frame.close();
      onRemoved();
    } catch (error) {
      failure = errorMessage(error);
    } finally {
      busy = false;
    }
  }
  function cancel(): void { if (!busy) void frame.close(); }
</script>

<SettingsSheet bind:this={frame} title={`Remove ${account.label}?`} onCancel={cancel} data-remove-account-sheet>
  {#if use}
    {#each removalLines(use) as line}<p>{#if line.strong}<strong>{line.strong}</strong>{" "}{/if}{line.text}</p>{/each}
    {#if choosesDefault}
      <div class="settings-field">New default
        <ChoiceMenu label="New default" wide placeholder="Choose an account" value={newDefault} disabled={busy}
          options={use.new_default_choices.map(choice => ({ value: choice.account_id, label: choice.name }))} onchange={value => (newDefault = value)} /></div>
    {/if}
  {:else if !failure}<p role="status">Checking what uses this account…</p>{/if}
  {#if failure}<p class="failure" role="alert">{failure}</p>{/if}
  <div class="settings-actions">
    <Button variant="ghost" disabled={busy} onclick={cancel}>Cancel</Button>
    {#if use}
      <Button class="remove-account" disabled={busy || (choosesDefault && !newDefault)} onclick={() => void remove()}>{use.running_agents.length ? "Stop and remove" : "Remove"}</Button>
    {:else if failure}<Button onclick={() => void read()}>Try again</Button>{/if}
  </div>
</SettingsSheet>

<style>
  .settings-actions :global(.remove-account:not(:disabled)), p.failure { color:var(--accent-error); }
</style>
