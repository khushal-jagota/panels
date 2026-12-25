<script lang="ts">
  /** Connects GitHub in the one connect sheet, and then the setup goes on. Only Coding needs it. */
  import { createQueries, createQuery } from "@tanstack/svelte-query";
  import { connectService, signInAgain } from "../../lib/connections/connect";
  import { installGit, programsQuery } from "../../lib/github/github";
  import { queries } from "../../lib/queryCatalogue";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import StageMark from "../StageMark.svelte";
  import OfficeStep from "../office/OfficeStep.svelte";

  let { skip = "Skip", onback, ondone }: { skip?: string; onback?: () => void; ondone: () => Promise<void> } = $props();

  const LOOK_FOR_GIT_MS = 5_000;
  const connections = createQuery(() => queries.connections());
  const accounts = $derived((connections.data?.accounts ?? []).filter(account => account.service === "github"));
  const connected = $derived(accounts.filter(account => account.state === "active"));
  const names = $derived(connected.flatMap(({ name }) => name ?? []).join(" and "));
  let connecting = $state(false);
  function connect(): void {
    connecting = true;
    if (accounts[0]) signInAgain(accounts[0]); else connectService({ service: "github", name: "GitHub" });
  }

  const machines = createQuery(() => queries.machines());
  const available = $derived((machines.data?.machines ?? []).filter(machine => machine.available));
  let installing = $state(false);
  const reads = createQueries(() => ({ queries: available.map(machine => ({ ...programsQuery(machine.machine_id), ...(installing ? { refetchInterval: LOOK_FOR_GIT_MS } : {}) })) }));
  const withoutGit = $derived(available.map((machine, index) => ({ machine, programs: reads[index]?.data })).find(item => item.programs?.git_installed === false));
  $effect(() => { if (!withoutGit) installing = false; });

  let problem = $state<string | null>(null);
  async function installWithApple(): Promise<void> {
    problem = null;
    installing = true;
    try { await installGit(withoutGit!.machine.machine_id); }
    catch (cause) { problem = errorMessage(cause); installing = false; }
  }

  let continuing = $state(false);
  async function next(): Promise<void> {
    continuing = true;
    problem = null;
    try { await ondone(); } catch (cause) { problem = errorMessage(cause); }
    continuing = false;
  }
  // A person who comes back to this step stays on it.
  $effect(() => { if (connecting && connected.length) { connecting = false; void next(); } });
</script>

<OfficeStep name="github" title={connected.length ? "GitHub is connected." : "Connect GitHub."}
  lead={names ? `As ${names}.` : "The Boss, Managers and staff can then read and change your code on GitHub."} {onback}>
    {#if withoutGit}
      <p class="looks" role="status">
        {#if installing}<StageMark state="current-running" aria-hidden="true" />Installing Git
        {:else}{withoutGit.programs?.apple_tools && available.length === 1 ? "This Mac" : withoutGit.machine.name} has no Git yet.
          {#if withoutGit.programs?.apple_tools}<button type="button" class="office-link" onclick={() => void installWithApple()}>Install it with Apple's tools</button>{/if}{/if}
      </p>
    {/if}
    {#snippet buttons()}
      {#if connected.length}<Button variant="primary" disabled={continuing} onclick={() => void next()}>Continue</Button>
      {:else}
        <Button variant="primary" onclick={connect}>Connect GitHub</Button>
        <Button disabled={continuing} onclick={() => void next()}>{skip}</Button>
      {/if}
      {#if problem}<p class="office-problem" role="alert">{problem}</p>{/if}
    {/snippet}
  </OfficeStep>

<style>
  .looks { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0; color: var(--tone-secondary); font: 14px/20px var(--font-ui); }
  .looks :global(.office-link) { margin: 0; font-size: 14px; }
</style>
