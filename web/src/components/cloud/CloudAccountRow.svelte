<script lang="ts">
  import type { Snippet } from "svelte";
  import { tasksRunThere } from "../../lib/cloud/words";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import DangerButton from "../connections/DangerButton.svelte";
  import ExpandingRow from "../connections/ExpandingRow.svelte";
  import ServiceIcon from "../connections/ServiceIcon.svelte";
  import SignInAgainKey from "../connections/SignInAgainKey.svelte";

  /* An account that cloud computers use, in the list of connections. It stays while a task needs it. */
  let { rowId, name, icon, account, ended, tasks, held = tasks > 0, about, isKey = false, warning, start, onagain, disconnect }: {
    rowId: string;
    name: string;
    /** Its service in the list of services. */
    icon: string;
    account: string | null;
    ended: boolean;
    /** How many tasks run with it now. */
    tasks: number;
    /** The home does not let it go now. */
    held?: boolean;
    about?: string;
    /** The account is a key that a person made. */
    isKey?: boolean;
    /** What a person must know before the account goes. */
    warning?: string;
    /** Stands across from Disconnect. */
    start: Snippet;
    onagain: () => void;
    disconnect: () => Promise<unknown>;
  } = $props();
  let refused = $state(false);
  let asks = $state(false);
  /** Stays after the first press, because a person needs longer to read it than the button asks. */
  let warned = $state(false);
  $effect(() => { if (asks) warned = true; });
  let leaving = $state(false);
  let error = $state<string | null>(null);
  async function leave(): Promise<void> {
    leaving = true;
    error = null;
    try { await disconnect(); }
    catch (problem) { error = errorMessage(problem); }
    finally { leaving = false; }
  }
</script>

{#snippet mark()}<ServiceIcon service={icon} {name} />{/snippet}
{#snippet key()}{#if ended}<SignInAgainKey {name} newKey={isKey} onclick={onagain} />{/if}{/snippet}
<ExpandingRow {rowId} {name} meta={ended ? "" : account ?? ""} icon={mark} end={key}>
  {#if about}<p>{about}</p>{/if}
  {#if refused && held}<p role="alert">{tasksRunThere(tasks)}</p>{:else if warned && warning}<p role="alert">{warning}</p>{:else if error}<p class="error" role="alert">{error}</p>{/if}
  <div class="foot">
    <span class="start">{@render start()}</span>
    {#if held}<Button variant="ghost" onclick={() => { refused = true; }}>Disconnect</Button>
    {:else}<DangerButton label="Disconnect" question="Disconnect for every agent?" bind:armed={asks} busy={leaving ? "Disconnecting…" : null} onconfirm={() => void leave()} />{/if}
  </div>
</ExpandingRow>

<style>
  p { margin:0; padding:var(--space-1) 0; font-size:var(--type-row); color:var(--tone-secondary); overflow-wrap:anywhere; }
  .error { color:var(--accent-error); }
  .foot { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:var(--space-2); margin-top:var(--space-2); }
  .start { display:flex; flex-wrap:wrap; gap:var(--space-2); }
</style>
