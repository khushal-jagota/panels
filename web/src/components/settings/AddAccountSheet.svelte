<script lang="ts">
  /* Adds an account: the warning first, then its name. The sign-in sheet of today follows. */
  import { tick } from "svelte";
  import Button from "../Button.svelte";
  import SettingsSheet from "./SettingsSheet.svelte";
  import { addAccount, renameAccount, sameName, SAME_NAME, typedName, type AgentAccount } from "../../lib/agentAccounts";
  import { errorMessage } from "../../lib/ui";

  let { onAdded }: { onAdded: (account: AgentAccount) => void } = $props();
  let frame: SettingsSheet;
  let program = $state({ key: "", label: "" });
  let accounts = $state<readonly AgentAccount[]>([]);
  let accepted = $state(false);
  let name = $state("");
  let presentName = $state("");
  let busy = $state(false);
  let failure = $state<string | null>(null);
  let nameField = $state<HTMLInputElement>();

  /** The second account needs a name for the first one too, because names show from now on. */
  const namesPresent = $derived(accounts.length === 1);
  const taken = $derived(!!name.trim() && sameName(namesPresent ? [{ name: presentName.trim() }] : accounts, name));
  const problem = $derived(taken ? SAME_NAME : failure);
  const ready = $derived(!!name.trim() && !taken && (!namesPresent || !!presentName.trim()));

  export function open(next: { key: string; label: string }, present: readonly AgentAccount[]): void {
    program = { key: next.key, label: next.label };
    accounts = present;
    accepted = false;
    name = "";
    presentName = present[0]?.name ?? "";
    failure = null;
    frame.open();
  }
  async function accept(): Promise<void> {
    accepted = true;
    await tick();
    nameField?.focus();
  }
  async function add(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (!ready || busy) return;
    busy = true;
    failure = null;
    try {
      const present = accounts[0];
      if (namesPresent && present && present.name !== presentName.trim()) {
        const renamed = await renameAccount(present.account_id, presentName.trim());
        accounts = [renamed];
      }
      const account = await addAccount(program.key, name.trim());
      if (await frame.close()) onAdded(account);
    } catch (error) {
      failure = errorMessage(error);
    } finally {
      busy = false;
    }
  }
  function cancel(): void { if (!busy) void frame.close(); }
</script>

<SettingsSheet bind:this={frame} title={`Add a ${program.label} account`} onCancel={cancel} data-add-account-sheet>
  {#if !accepted}
    <p>You use several accounts at your own discretion. Check the provider's terms first.</p>
    <p>A new account starts without the settings, plugins and connections of your first one.</p>
    <div class="settings-actions">
      <Button variant="ghost" onclick={cancel}>Cancel</Button>
      <Button variant="primary" onclick={() => void accept()}>I accept</Button>
    </div>
  {:else}
    <form onsubmit={add}>
      <label class="settings-field">Name of the new account
        <input class="settings-input" placeholder="Work" autocomplete="off" spellcheck="false" bind:this={nameField}
          bind:value={() => name, value => { name = typedName(value); failure = null; }} /></label>
      {#if namesPresent}
        <label class="settings-field">Name of your present account
          <input class="settings-input" autocomplete="off" spellcheck="false"
            bind:value={() => presentName, value => { presentName = typedName(value); failure = null; }} /></label>
      {/if}
      {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
      <div class="settings-actions">
        <Button variant="ghost" disabled={busy} onclick={cancel}>Cancel</Button>
        <Button variant="primary" type="submit" disabled={!ready || busy}>Continue</Button>
      </div>
    </form>
  {/if}
</SettingsSheet>

<style>
  form { display:grid; gap:var(--space-4); }
  form :global(p.problem) { color:var(--accent-error); }
</style>
