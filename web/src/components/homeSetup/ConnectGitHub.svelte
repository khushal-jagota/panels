<script lang="ts">
  /** Connects GitHub in the one connect sheet, and then the setup goes on. Only Coding needs it. */
  import { createQueries } from "@tanstack/svelte-query";
  import { createQuery } from "../../lib/createQuery";
  import { connectGitHub } from "../../lib/connections/connect";
  import { installGit, programsQuery, type GitHubPrograms } from "../../lib/github/github";
  import { copyToClipboard } from "../../lib/clipboard";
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
    connectGitHub(accounts);
  }

  const machines = createQuery(() => queries.machines());
  const available = $derived((machines.data?.machines ?? []).filter(machine => machine.available));
  const reads = createQueries(() => ({ queries: available.map(machine => ({ ...programsQuery(machine.machine_id),
    refetchInterval: (read: { state: { data?: GitHubPrograms } }) => read.state.data?.git_installed === false ? LOOK_FOR_GIT_MS : false })) }));
  const withoutGit = $derived(available.map((machine, index) => ({ machine, programs: reads[index]?.data })).find(item => item.programs?.git_installed === false));
  const anyGit = $derived(reads.some(read => read.data?.git_installed));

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
      {@const { git_command: command, apple_tools: apple } = withoutGit.programs!}
      <div class="git">
        <p><b>{anyGit ? "Git is missing." : "First, install Git."}</b>
          {withoutGit.machine.is_home ? `The ${apple ? "Mac" : "computer"} that runs Regular Staff` : withoutGit.machine.name} needs it to work with your code.{command ? " Run this in a terminal there:" : ""}</p>
        {#if command}<div class="command"><code>{command}</code><Button onclick={() => void copy(command)}>{copied ? "Copied" : "Copy"}</Button></div>
        {:else if apple}<Button onclick={() => void installWithApple()}>{asked ? "Open Apple's window again" : "Install it with Apple's tools"}</Button>{/if}
        <p class="looks" role="status"><StageMark state="current-running" aria-hidden="true" />Looking for Git. This note goes away when Git is there.</p>
      </div>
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
  .looks { display: flex; align-items: baseline; gap: 6px; margin: 0; color: var(--tone-secondary); font: 14px/20px var(--font-ui); }
  .git { --tone-secondary: var(--office-card-secondary); display: grid; justify-items: start; gap: 12px; padding: 14px 16px; border-radius: 12px; background: var(--surface-1); color: var(--tone-primary); }
  .git p { margin: 0; color: var(--tone-secondary); font: 14px/21px var(--font-ui); }
  .git b { color: var(--tone-primary); font-weight: 500; }
  .command { display: flex; align-items: center; gap: 8px; width: 100%; box-sizing: border-box; padding: 6px 6px 6px 12px; border-radius: 8px; background: var(--surface-2); }
  code { flex: 1; min-width: 0; font: 13px/20px var(--font-mono); overflow-wrap: anywhere; user-select: all; }
</style>
