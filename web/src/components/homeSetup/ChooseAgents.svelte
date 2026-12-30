<script lang="ts">
  import { computer } from "../../desktop/computer";
  /** The agents of one machine: install them, sign in, and go on when one can answer. */
  import { onDestroy, onMount, untrack } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { createSheetPorts } from "../../lib/conversation/backendSignInSheet";
  import type { BackendSnapshot } from "../../lib/conversation/wire";
  import type { DriverPresentation } from "../../lib/drivers/contracts";
  import { AgentWatch, homeAgents, type WatchedAgent } from "../../lib/homeSetup/agentWatch.svelte";
  import { fold } from "../../lib/motion/fold";
  import { onTheirWay } from "../../lib/homeSetup/startedAgent";
  import { queries } from "../../lib/queryCatalogue";
  import { errorMessage } from "../../lib/ui";
  import Button from "../Button.svelte";
  import StageMark from "../StageMark.svelte";
  import AgentMark from "./AgentMark.svelte";
  import OfficeStep from "../office/OfficeStep.svelte";
  import BackendSignInSheet from "../settings/BackendSignInSheet.svelte";

  let { machineId, home, onback, onchosen }: {
    /** A machine that joined the home. Null: the machine of the home. */
    machineId: string | null;
    /** Where the home is, when the Mac app knows it. */
    home: "this-mac" | "server" | null;
    onback?: () => void;
    onchosen: () => Promise<void>;
  } = $props();

  const watch = untrack(() => machineId === null ? homeAgents : new AgentWatch(machineId));
  onDestroy(() => { if (watch !== homeAgents) watch.stop(); });
  const drivers = createQuery(() => queries.drivers());
  const machines = createQuery(() => queries.machines());
  const machine = $derived(machines.data?.machines.find(item => machineId ? item.machine_id === machineId : item.is_home));
  const rows = $derived(watch.agents(drivers.data?.drivers ?? []));
  const ready = $derived(rows.filter(row => row.state === "ready"));
  const waiting = $derived(rows.filter(row => row.state !== "ready"));
  /** An install that runs or failed stays in view, and so does an agent that the person started here. */
  const moving = $derived([...waiting.filter(row => row.state === "installing" || row.state === "install_failed"), ...onTheirWay(waiting, watch.started)]);
  const first = $derived(waiting.filter(row => row.driver.first_in_setup));
  const inView = $derived([...first, ...waiting.filter(row => !first.includes(row) && moving.includes(row))]);
  const others = $derived(waiting.filter(row => !inView.includes(row)));
  const byPerson = (row: WatchedAgent) => row.state === "installed_by_person";
  const behind = $derived([...others.filter(row => !byPerson(row)), ...others.filter(byPerson)]);
  let showsAll = $state(false);
  const othersId = $props.id();

  function look(): void { if (document.visibilityState === "visible") void watch.read(true); }
  onMount(() => { void watch.read(false).then(() => watch.read(true)); });

  let opened = $state<string | null>(null);
  let looking = $state<string | null>(null);
  let notFound = $state<string | null>(null);
  async function checkAgain(key: string): Promise<void> {
    looking = key;
    notFound = null;
    await watch.read(true);
    looking = null;
    if (!ready.some(row => row.key === key)) notFound = key;
  }

  let sheet: BackendSignInSheet;
  const ports = createSheetPorts(() => watch.read(true), undefined);
  function signIn(driver: DriverPresentation, snapshot: BackendSnapshot): void {
    if (!machine) return;
    watch.start(driver.driver_kind);
    sheet.open({ key: driver.driver_kind, label: driver.label }, "sign_in",
      [{ machineId: machine.machine_id, name: machine.name, available: machine.available, snapshot }]);
    sheet.start();
  }

  const machineWords = $derived(machineId || home === "this-mac" ? `this ${computer}` : "your server");
  const lead = $derived(machineId ? `These work on this ${computer}.`
    : home === "server" ? "These are the AIs that work on your server. You need one." : "These are the AIs that do the work. You need one.");

  let continuing = $state(false);
  let problem = $state<string | null>(null);
  async function next(): Promise<void> {
    continuing = true;
    problem = null;
    try { await onchosen(); }
    catch (cause) { problem = errorMessage(cause); continuing = false; }
  }
</script>

<svelte:window onfocus={look} />
<svelte:document onvisibilitychange={look} />

{#snippet runs(words: string)}<span class="runs" role="status"><StageMark state="current-running" aria-hidden="true" />{words}</span>{/snippet}

{#snippet checking(key: string)}
  <Button variant="ghost" disabled={looking === key} onclick={() => void checkAgain(key)}>Check again</Button>
  {#if looking === key}{@render runs("Looking")}{:else if notFound === key}<span class="runs" role="status">Not found yet</span>{/if}
{/snippet}

{#snippet chevron()}<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg>{/snippet}

{#snippet agent({ driver, card, label, state, problem: reason, warning }: WatchedAgent)}
  {@const key = driver.driver_kind}
  {@const own = state === "installed_by_person" ? driver.installed_by_person : undefined}
  <div class="agent" data-agent={key} data-agent-state={state}>
    <AgentMark icon={driver.icon} />
    <b>{label}</b>
    <span class="account">
      {#if own}{driver.machine_named ? "An administrator sets it up" : "You install it"}
      {:else if state === "install_failed"}Did not install
      {:else if state === "cannot_answer"}{card.installed ? "Installed" : ""}
      {:else if driver.first_in_setup}{driver.account_name ? `Uses your ${driver.account_name} account` : ""}
      {:else if state === "ready" && !watch.madeReady.includes(key)}Already on {machineWords}
      {:else}{driver.account_name ?? ""}{/if}
    </span>
    <span class="action">
      {#if state === "ready"}<span class="done" role="img" aria-label="Ready"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 8.4 2.7 2.7 5.3-6" /></svg></span>
      {:else if state === "installing"}{@render runs("Installing")}
      {:else if own}
        <Button variant="ghost" class="unfolds how-to" aria-expanded={opened === key} aria-label={`How to install ${label}`} onclick={() => { opened = opened === key ? null : key; }}>How to{@render chevron()}</Button>
      {:else if state === "sign_in" || state === "install_failed"}
        {@const again = state === "install_failed"}
        <Button aria-label={again ? `Try ${label} again` : `Sign in to ${label}`} disabled={!machine} onclick={() => signIn(driver, card)}>{again ? "Try again" : "Sign in"}</Button>
      {/if}
    </span>
  </div>
  {#if own}
    <div class="more" inert={opened !== key} use:fold={{ open: opened === key }}><div>
      <p>{own.how.replaceAll("{machine}", machineWords)}</p>
      <div class="do">
        <a class="button button--secondary" href={own.page} target="_blank" rel="noreferrer">{driver.machine_named ? "Open the steps" : "Open its page"}</a>
        {@render checking(key)}
      </div>
    </div></div>
  {:else if reason || state === "cannot_answer"}
    <div class="more"><div>
      {#if reason}<p>{reason}</p>{/if}
      {#if state !== "install_failed"}<div class="do">{@render checking(key)}</div>{/if}
    </div></div>
  {:else if warning}
    <div class="more"><div><p data-agent-warning>{warning}</p></div></div>
  {/if}
{/snippet}

<OfficeStep name="agents" title="Choose your agents." {lead} wide {onback}>
  <div class="agents">
    {#if rows.length === 0}
      <div class="agent">
        {#if watch.problem ?? drivers.error}
          <span class="reason">{watch.problem ?? errorMessage(drivers.error)}</span>
          <span class="action"><Button onclick={() => { void drivers.refetch(); void watch.read(true); }}>Try again</Button></span>
        {:else}{@render runs("Looking")}{/if}
      </div>
    {/if}
    {#if ready.length > 0}
      <h2>Ready</h2>
      {#each ready as row (row.key)}{@render agent(row)}{/each}
      {#if inView.length > 0}<h2>{first.length > 0 ? "Start with one of these" : "More agents"}</h2>{/if}
    {/if}
    {#each inView as row (row.key)}{@render agent(row)}{/each}
    {#if behind.length > 0}
      <Button variant="ghost" class="unfolds others" aria-expanded={showsAll} aria-controls={othersId} onclick={() => { showsAll = !showsAll; }}>{behind.length} more {behind.length === 1 ? "agent" : "agents"}{@render chevron()}</Button>
      <div class="behind" id={othersId} inert={!showsAll} use:fold={{ open: showsAll }}><div>
        {#each behind as row (row.key)}{@render agent(row)}{/each}
      </div></div>
    {/if}
  </div>
  {#snippet buttons()}
    <Button variant="primary" disabled={continuing || !machineId && ![...ready, ...onTheirWay(rows, watch.started)].some(row => !row.driver.worker_only)} onclick={() => void next()}>Continue</Button>
    {#if problem}<p class="office-problem" role="alert">{problem}</p>{/if}
  {/snippet}
</OfficeStep>
<BackendSignInSheet bind:this={sheet} {ports} />

<style>
  .agents { --tone-secondary: var(--office-card-secondary); --tone-tertiary: var(--office-card-secondary); padding: 6px 0 12px; border-radius: 12px; background: var(--surface-1); color: var(--tone-primary); }
  h2 { margin: 0; padding: 12px 16px 4px; color: var(--tone-tertiary); font: 500 12.5px/18px var(--font-ui); }
  h2:first-child { padding-top: 8px; }
  .agent { display: flex; align-items: center; gap: 10px; min-height: 46px; padding: 0 14px; font: 14px/20px var(--font-ui); }
  b { flex: none; font-weight: 500; }
  .account { min-width: 0; color: var(--tone-tertiary); font-size: 13px; line-height: 17px; overflow-wrap: anywhere; }
  .action { flex: none; margin-left: auto; }
  .done { display: grid; place-items: center; width: 18px; height: 18px; margin-right: 4px; border-radius: var(--radius-pill); background: var(--tone-strong); color: var(--surface-1); }
  .done svg { width: 14px; height: 14px; }
  svg { fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
  .agents :global(.unfolds) { gap: 3px; }
  .agents :global(.how-to) { margin-right: -6px; }
  .agents :global(.others) { margin: 6px; color: var(--tone-secondary); }
  .agents :global(.unfolds svg) { width: 13px; height: 13px; stroke-width: 1.6; transition: transform var(--timing-move-duration) var(--timing-ease); }
  .agents :global(.unfolds[aria-expanded="true"] svg) { transform: rotate(180deg); }
  .runs { display: inline-flex; align-items: center; gap: 6px; color: var(--tone-secondary); font: 13px/20px var(--font-ui); white-space: nowrap; }
  .reason { color: var(--tone-secondary); }
  .more, .behind { overflow: hidden; }
  .more > div { padding: 0 14px 12px 50px; }
  p { margin: 0; }
  .more p { margin-bottom: 10px; color: var(--tone-secondary); font: 14px/21px var(--font-ui); text-wrap: pretty; overflow-wrap: anywhere; }
  .do { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  @media (prefers-reduced-motion: reduce) { .agents :global(.unfolds svg) { transition: none; } }
</style>
