<script lang="ts">
  /** Connects GitHub on each machine, then the person chooses the code. Only Coding needs it. */
  import { createQueries, createQuery, useQueryClient } from "@tanstack/svelte-query";
  import { addProjects, githubQuery, installGit, readRepositories, type GitHubRepository, type GitHubStatus } from "../../lib/github/github";
  import { copyToClipboard } from "../../lib/clipboard";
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
  const reads = createQueries(() => ({ queries: available.map(machine => {
    const query = githubQuery(machine.machine_id);
    return { ...query, refetchInterval: (read: { state: { data?: GitHubStatus } }) => {
      const { git_installed, installing_gh } = read.state.data ?? {};
      return git_installed === false || installing_gh ? LOOK_FOR_GIT_MS : false;
    } };
  }) }));
  const known = $derived(available.map((machine, index) => ({ machine, status: reads[index]?.data ?? null, error: reads[index]?.error ?? null })));
  const connected = $derived(known.find(item => item.status?.state === "connected"));
  const withoutGit = $derived(known.find(item => item.status && !item.status.git_installed));
  const canConnect = $derived(known.filter(item => item.status?.git_installed));
  const reread = (machineId: string) => client.invalidateQueries({ queryKey: githubQuery(machineId).queryKey });

  let signIn: GitHubSignInSheet;
  function connect(): void {
    const list = canConnect.map(({ machine, status }) => ({ machineId: machine.machine_id, name: machine.name, available: true, ghInstalled: status!.gh_installed }));
    if (list.length === 1) signIn.connect(list[0]!); else signIn.open(list);
  }

  let problem = $state<string | null>(null);
  /** The person asked for Apple's window. They can close it, so the button stays. */
  let asked = $state(false);
  async function installWithApple(): Promise<void> {
    problem = null;
    try { await installGit(withoutGit!.machine.machine_id); asked = true; }
    catch (cause) { problem = errorMessage(cause); }
  }
  let copied = $state(false);
  async function copy(command: string): Promise<void> { copied = await copyToClipboard(command); }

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
  <OfficeStep name="github" title="Connect GitHub." lead="The Boss, Managers and staff can then read and change your code on GitHub." {onback}>
    {#if withoutGit}
      {@const { git_command: command, apple_tools: apple } = withoutGit.status!}
      <div class="git">
        <p><b>{canConnect.length ? "Git is missing." : "First, install Git."}</b>
          {withoutGit.machine.is_home ? `The ${apple ? "Mac" : "computer"} that runs Regular Staff` : withoutGit.machine.name} needs it to work with your code.{command ? " Run this in a terminal there:" : ""}</p>
        {#if command}<div class="command"><code>{command}</code><Button onclick={() => void copy(command)}>{copied ? "Copied" : "Copy"}</Button></div>
        {:else if apple}<Button onclick={() => void installWithApple()}>{asked ? "Open Apple's window again" : "Install it with Apple's tools"}</Button>{/if}
        <p class="looks" role="status"><StageMark state="current-running" aria-hidden="true" />Looking for Git. This page goes on by itself.</p>
      </div>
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
  .git { --tone-secondary: var(--office-card-secondary); display: grid; justify-items: start; gap: 12px; padding: 14px 16px; border-radius: 12px; background: var(--surface-1); color: var(--tone-primary); }
  .git p { margin: 0; color: var(--tone-secondary); font: 14px/21px var(--font-ui); }
  .git b { color: var(--tone-primary); font-weight: 500; }
  .command { display: flex; align-items: center; gap: 8px; width: 100%; box-sizing: border-box; padding: 6px 6px 6px 12px; border-radius: 8px; background: var(--surface-2); }
  code { flex: 1; min-width: 0; font: 13px/20px var(--font-mono); overflow-wrap: anywhere; user-select: all; }
  span { color: var(--tone-secondary); font: 14px/20px var(--font-ui); }
</style>
