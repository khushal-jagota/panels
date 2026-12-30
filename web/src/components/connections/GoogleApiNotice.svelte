<script lang="ts">
  import type { ConnectionAccount } from "../../../../server/shared/connections";
  import { connectionProblem } from "../../lib/connections/problem";
  import { mutateJsonAndWaitForScreen } from "../../lib/mutate";
  import Button from "../Button.svelte";

  let { account }: { account: ConnectionAccount } = $props();
  let busy = $state(false);
  let result = $state("");

  async function retry() {
    busy = true;
    result = "";
    try {
      const { checked } = await mutateJsonAndWaitForScreen<{ checked: boolean }>(`/api/connections/accounts/${account.account_id}/check`, { method: "POST", body: {} });
      result = checked ? "Google has not confirmed access yet. Wait a few minutes and try again." : "This service has no separate check. Ask the agent to try the read again.";
    } catch (error) {
      result = connectionProblem(error);
    } finally {
      busy = false;
    }
  }
</script>

{#if account.google_api}
  {@const api = account.google_api}
  <div class="notice" role="status">
    <strong>{api.name} is off at Google.</strong>
    <p>{account.name ?? account.service_name} is still connected. {#if !api.address}Find {api.name} in your project in Google Cloud Console. {/if}Press <b>Enable</b>, wait a few minutes, then try again.</p>
    <div class="actions">
      {#if api.address}<Button variant="primary" href={api.address} target="_blank" rel="noopener noreferrer">Open Google Console ↗</Button>{/if}
      <Button disabled={busy} onclick={retry}>{busy ? "Checking…" : "Try again"}</Button>
    </div>
    {#if result}<p>{result}</p>{/if}
  </div>
{/if}

<style>
  .notice { margin:0 var(--space-4) var(--space-3); padding:var(--space-4); background:var(--surface-raised); border:1px solid var(--tone-tertiary); border-radius:14px; font-size:var(--type-row); line-height:1.45; overflow-wrap:anywhere; }
  p { color:var(--tone-secondary); margin:var(--space-1) 0 0; }
  .actions { display:flex; flex-wrap:wrap; gap:var(--space-2); margin-top:var(--space-3); }
</style>
