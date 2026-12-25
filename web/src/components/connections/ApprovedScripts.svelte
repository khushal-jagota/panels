<script lang="ts">
  import type { ConnectionAccount } from "../../../../server/shared/connections";
  import { takeBackScript } from "../../lib/connections/connect";
  import { connectionProblem } from "../../lib/connections/problem";
  import Button from "../Button.svelte";

  /* The scripts that a person approved for one account. */
  let { account }: { account: ConnectionAccount } = $props();
  let busy = $state<string | null>(null);
  let error = $state<string | null>(null);

  async function takeBack(approvalId: string): Promise<void> {
    busy = approvalId;
    error = null;
    try { await takeBackScript(account.account_id, approvalId); }
    catch (problem) { error = connectionProblem(problem); }
    finally { busy = null; }
  }
</script>

<div class="scripts" role="group" aria-label="Scripts">
  <span class="scripts-title">Scripts</span>
  {#each account.scripts as script (script.approval_id)}
    {@const act = script.built_in ? "Turn off" : "Ask again"}
    <div class="script" data-approved-script={script.name}>
      <span class="script-name" title={script.name}>{script.name}</span>
      {#if script.covers === "reading"}<span class="script-covers">Only reads</span>{/if}
      <Button variant="ghost" disabled={busy !== null} aria-label={`${act}: ${script.name}`} onclick={() => void takeBack(script.approval_id)}>{act}</Button>
    </div>
  {/each}
  {#if error}<p class="scripts-error" role="alert">{error}</p>{/if}
</div>

<style>
  .scripts { padding-top:var(--space-3); }
  .scripts-title { display:block; padding-bottom:var(--space-1); font-size:var(--type-row); font-weight:600; color:var(--tone-strong); }
  .script { display:flex; align-items:center; gap:var(--space-2); min-height:32px; padding-left:14px; }
  .script > :global(.button) { flex:none; margin-right:calc(-1 * var(--button-pad-x)); }
  .script-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-size:var(--type-row); color:var(--tone-primary); }
  .script-covers { flex:none; font-size:var(--type-small); color:var(--tone-tertiary); }
  .scripts-error { margin:var(--space-1) 0 0; font-size:var(--type-small); color:var(--accent-error); }
  @media (max-width:720px) { .script { min-height:40px; padding-left:var(--space-2); } }
</style>
