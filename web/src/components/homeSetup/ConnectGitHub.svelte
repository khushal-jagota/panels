<script lang="ts">
  /** Connects GitHub on each machine, then the person chooses the code. Only Coding needs it. */
  import { createQueries, createQuery, useQueryClient } from "@tanstack/svelte-query";
  import { addProjects, githubQuery, installGit, readRepositories, type GitHubRepository } from "../../lib/github/github";
  import { queries } from "../../lib/queryCatalogue";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import GitHubCodeList from "../github/GitHubCodeList.svelte";
  import GitHubSignInSheet from "../github/GitHubSignInSheet.svelte";
  import StageMark from "../StageMark.svelte";
  import OfficeStep from "../office/OfficeStep.svelte";

  let { skip = "Skip", onback, ondone }: { skip?: string; onback?: () => void; ondone: () => Promise<void> } = $props();

  const LOOK_FOR_GIT_MS = 5_000;
  const client = useQueryClient();
  const machines = createQuery(() => queries.machines());
  const available = $derived((machines.data?.machines ?? []).filter(machine => machine.available));
  let installing = $state(false);
  const reads = createQueries(() => ({ queries: available.map(machine => ({ ...githubQuery(machine.machine_id), ...(installing ? { refetchInterval: LOOK_FOR_GIT_MS } : {}) })) }));
  const known = $derived(available.map((machine, index) => ({ machine, status: reads[index]?.data ?? null, error: reads[index]?.error ?? null })));
  const connected = $derived(known.find(item => item.status?.state === "connected"));
  const withoutGit = $derived(known.find(item => item.status && !item.status.git_installed));
  const canConnect = $derived(known.filter(item => item.status?.git_installed));
  const reread = (machineId: string) => client.invalidateQueries({ queryKey: githubQuery(machineId).queryKey });
  $effect(() => { if (!withoutGit) installing = false; });

  let signIn: GitHubSignInSheet;
  function connect(): void {
    const list = canConnect.map(({ machine, status }) => ({ machineId: machine.machine_id, name: machine.name, available: true, ghInstalled: status!.gh_installed }));
    if (list.length === 1) signIn.connect(list[0]!); else signIn.open(list);
  }

  let problem = $state<string | null>(null);
  async function installWithApple(): Promise<void> {
    problem = null;
    installing = true;
    try { await installGit(withoutGit!.machine.machine_id); }
    catch (cause) { problem = errorMessage(cause); installing = false; }
  }

  let repositories = $state.raw<GitHubRepository[] | null>(null);
  let chosen = $state<string[]>([]);
  async function readCode(machineId: string): Promise<void> {
    problem = null;
    try { repositories = await readRepositories(machineId); } catch (cause) { problem = errorMessage(cause); }
  }
  const source = $derived(connected?.machine.machine_id);
  $effect(() => { if (source) void readCode(source); });

  let continuing = $state(false);
  async function next(add: boolean): Promise<void> {
    continuing = true;
    problem = null;
    try {
      if (add) await addProjects((repositories ?? []).filter(item => chosen.includes(item.full_name)));
      await ondone();
    } catch (cause) { problem = errorMessage(cause); }
    continuing = false;
  }
</script>

{#snippet problemLine()}{#if problem}<p class="office-problem" role="alert">{problem}</p>{/if}{/snippet}

{#if connected}
  <OfficeStep name="code" title="Choose your code." lead={`Connected as ${connected.status?.account}. Each one becomes a project.`} {onback} wide>
    {#if repositories}<div class="code"><GitHubCodeList {repositories} bind:chosen /></div>
    {:else if !problem}<p class="looks" role="status"><StageMark state="current-running" aria-hidden="true" />Loading your code</p>{/if}
    {#snippet buttons()}
      {#if repositories === null && problem}<Button variant="primary" onclick={() => void readCode(source!)}>Try again</Button>{/if}
      <Button variant={chosen.length ? "primary" : "secondary"} disabled={continuing} onclick={() => void next(chosen.length > 0)}>{chosen.length ? "Continue" : skip}</Button>
      {#if chosen.length > 1}<span>{chosen.length} chosen</span>{/if}
      {@render problemLine()}
    {/snippet}
  </OfficeStep>
{:else}
  <OfficeStep name="github" title="Connect GitHub." lead="The Boss, Managers and Workers can then read and change your code on GitHub." {onback}>
    {#if withoutGit}
      <p class="looks" role="status">
        {#if installing}<StageMark state="current-running" aria-hidden="true" />Installing Git
        {:else}{withoutGit.status?.apple_tools && available.length === 1 ? "This Mac" : withoutGit.machine.name} has no Git yet.
          {#if withoutGit.status?.apple_tools}<button type="button" class="office-link" onclick={() => void installWithApple()}>Install it with Apple's tools</button>{/if}{/if}
      </p>
    {/if}
    {#snippet buttons()}
      <Button variant="primary" disabled={canConnect.length === 0} onclick={connect}>Connect GitHub</Button>
      <Button disabled={continuing} onclick={() => void next(false)}>{skip}</Button>
      {@render problemLine()}
    {/snippet}
  </OfficeStep>
{/if}
<GitHubSignInSheet bind:this={signIn} onChanged={reread} />

<style>
  .code { --tone-secondary: var(--office-card-secondary); --tone-tertiary: var(--office-card-secondary); border-radius: var(--radius-lg); background: var(--surface-1); }
  .looks { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0; color: var(--tone-secondary); font: 14px/20px var(--font-ui); }
  .looks :global(.office-link) { margin: 0; font-size: 14px; }
  span { color: var(--tone-secondary); font: 14px/20px var(--font-ui); }
</style>
