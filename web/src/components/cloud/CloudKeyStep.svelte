<script lang="ts">
  import { onDestroy } from "svelte";
  import { saveAgentKey } from "../../lib/cloud/requests";
  import type { SetupStep } from "../../lib/cloud/setupSteps";
  import { whoPays } from "../../lib/cloud/words";
  import { errorMessage } from "../../lib/ui";

  /* The key of an agent for all cloud computers. The home tests it before it keeps it. */
  let { step, change, ondone }: { step: SetupStep & { kind: "key" }; change: (next: () => void) => void; ondone: () => void } = $props();
  const cost = $derived(whoPays(step));
  let key = $state("");
  let busy = $state(false);
  let error = $state<string | null>(null);
  let gone = false;
  onDestroy(() => { gone = true; });

  async function connect(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (busy || !key.trim()) return;
    busy = true;
    try {
      await saveAgentKey(step.key, key.trim());
      if (!gone) ondone();
    } catch (problem) {
      if (!gone) change(() => { error = errorMessage(problem); });
    } finally { busy = false; }
  }
</script>

{#if error}<p class="error" role="alert">{error}</p>{/if}
{#if step.page}<a class="button button--secondary wide" href={step.page} target="_blank" rel="noopener noreferrer">Get a key from {step.company} ↗</a>{/if}
{#if cost}<p>{cost}</p>{/if}
<form onsubmit={event => void connect(event)}>
  <label class="settings-field">Key<input class="settings-input" type="password" autocomplete="off" spellcheck="false" bind:value={key} /></label>
  <button type="submit" class="button button--primary wide" disabled={busy || !key.trim()}>Connect</button>
</form>
<small>Once, for all your cloud computers.</small>

<style>
  a + p, a + form { margin-top:var(--space-3); }
</style>
