<script lang="ts">
  /** The agents of one machine: install them, sign in, and go on when one can answer. */
  import { onMount } from "svelte";
  import { createQuery } from "@tanstack/svelte-query";
  import { createSheetPorts } from "../../lib/conversation/backendSignInSheet";
  import { ConversationWireError, queuedBackendUpdate, readBackends, type BackendSnapshot } from "../../lib/conversation/wire";
  import type { DriverPresentation } from "../../lib/drivers/contracts";
  import { agentRow } from "../../lib/homeSetup/agentRow";
  import { fold } from "../../lib/motion/fold";
  import { queries } from "../../lib/queryCatalogue";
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

  const INSTALL_POLL_MS = 5_000;
  const drivers = createQuery(() => queries.drivers());
  const machines = createQuery(() => queries.machines());
  const machine = $derived(machines.data?.machines.find(item => machineId ? item.machine_id === machineId : item.is_home));

  let cards = $state.raw<BackendSnapshot[] | null>(null);
  let reads = 0;
  let readProblem = $state<string | null>(null);
  /** `ask` makes the machine look again. Without it, the home answers with what it knows. */
  async function read(ask: boolean): Promise<void> {
    const mine = ++reads;
    try {
      const found = await readBackends(ask, machineId ?? undefined);
      if (mine !== reads) return;
      cards = found;
      readProblem = null;
    } catch (cause) {
      if (mine === reads) readProblem = sentence(cause);
    }
  }
  const sentence = (cause: unknown) => cause instanceof Error ? cause.message : "The request did not succeed.";

  const rows = $derived((drivers.data?.drivers ?? []).flatMap(driver => {
    const card = cards?.find(item => item.backend_key === driver.driver_kind);
    return card ? [{ driver, card, label: card.machine_agent_name ?? driver.label, ...agentRow(card, driver) }] : [];
  }));
  const ready = $derived(rows.filter(row => row.state === "ready"));
  const more = $derived(rows.filter(row => row.state !== "ready"));

  // Only a read that asks says that an install runs, and it asks for every agent. So a running
  // install is asked for alone, and its end asks for all of them once.
  const installs = $derived(rows.filter(row => row.state === "installing")
    .map(row => `${row.driver.driver_kind} ${row.card.pending_update!.update_id}`).join("\n"));
  $effect(() => {
    const installsOn = machine?.machine_id;
    if (installs === "" || !installsOn) return;
    const running = installs.split("\n").map(install => install.split(" ") as [string, string]);
    const timer = setInterval(async () => {
      const ended = await Promise.all(running.map(([key, id]) => queuedBackendUpdate(key, installsOn, id)
        // 409: the machine restarted and does not know this install any more.
        .then(answer => answer.outcome !== "queued", cause => cause instanceof ConversationWireError && cause.status === 409)));
      if (ended.includes(true)) void read(true);
    }, INSTALL_POLL_MS);
    return () => clearInterval(timer);
  });

  function look(): void { if (document.visibilityState === "visible") void read(true); }
  onMount(() => { void read(false).then(() => read(true)); });

  let opened = $state<string | null>(null);
  let looking = $state<string | null>(null);
  let notFound = $state<string | null>(null);
  async function checkAgain(key: string): Promise<void> {
    looking = key;
    notFound = null;
    await read(true);
    looking = null;
    if (!ready.some(row => row.driver.driver_kind === key)) notFound = key;
  }

  let sheet: BackendSignInSheet;
  const ports = createSheetPorts(() => read(true));
  function signIn(driver: DriverPresentation, snapshot: BackendSnapshot): void {
    if (!machine) return;
    sheet.open({ key: driver.driver_kind, label: driver.label }, "sign_in",
      [{ machineId: machine.machine_id, name: machine.name, available: machine.available, snapshot }]);
    sheet.start();
  }

  const machineWords = $derived(machineId || home === "this-mac" ? "this Mac" : "your server");
  const lead = $derived(machineId ? "These work on this Mac."
    : home === "server" ? "These are the AIs that work on your server. You need one." : "These are the AIs that do the work. You need one.");

  let continuing = $state(false);
  let problem = $state<string | null>(null);
  async function next(): Promise<void> {
    continuing = true;
    problem = null;
    try { await onchosen(); }
    catch (cause) { problem = sentence(cause); continuing = false; }
  }
</script>

<svelte:window onfocus={look} />
<svelte:document onvisibilitychange={look} />

{#snippet runs(words: string)}<span class="runs" role="status"><StageMark state="current-running" aria-hidden="true" />{words}</span>{/snippet}

{#snippet checking(key: string)}
  <Button variant="ghost" disabled={looking === key} onclick={() => void checkAgain(key)}>Check again</Button>
  {#if looking === key}{@render runs("Looking")}{:else if notFound === key}<span class="runs" role="status">Not found yet</span>{/if}
{/snippet}

<OfficeStep name="agents" title="Choose your agents." {lead} wide {onback}>
  <div class="agents">
    {#if rows.length === 0}
      <div class="agent">
        {#if readProblem ?? drivers.error}
          <span class="reason">{readProblem ?? sentence(drivers.error)}</span>
          <span class="action"><Button onclick={() => { void drivers.refetch(); void read(true); }}>Try again</Button></span>
        {:else}{@render runs("Looking")}{/if}
      </div>
    {/if}
    {#each [["Ready", ready], ["More agents", more]] as const as [heading, list] (heading)}
      {#if list.length > 0 && ready.length > 0}<h2>{heading}</h2>{/if}
      {#each list as { driver, card, label, state, problem: reason, warning } (driver.driver_kind)}
        {@const key = driver.driver_kind}
        {@const own = state === "installed_by_person" ? driver.installed_by_person : undefined}
        <div class="agent" data-agent={key} data-agent-state={state}>
          <AgentMark icon={driver.icon} />
          <b>{label}</b>
          <span class="account">
            {#if own}{driver.machine_named ? "An administrator sets it up" : "You install it"}
            {:else if state === "install_failed"}Did not install
            {:else if state === "cannot_answer"}{card.installed ? "Installed" : ""}
            {:else}{driver.account_name ?? ""}{/if}
          </span>
          <span class="action">
            {#if state === "ready"}<span class="done" role="img" aria-label="Ready"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 8.4 2.7 2.7 5.3-6" /></svg></span>
            {:else if state === "installing"}{@render runs("Installing")}
            {:else if own}
              <Button variant="ghost" class="how-to" aria-expanded={opened === key} aria-label={`How to install ${label}`} onclick={() => { opened = opened === key ? null : key; }}>How to<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg></Button>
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
      {/each}
    {/each}
  </div>
  {#snippet buttons()}
    <Button variant="primary" disabled={continuing || ready.length === 0 && !machineId} onclick={() => void next()}>Continue</Button>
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
  .account { min-width: 0; overflow: hidden; color: var(--tone-tertiary); font-size: 13px; text-overflow: ellipsis; white-space: nowrap; }
  .action { flex: none; margin-left: auto; }
  .done { display: grid; place-items: center; width: 18px; height: 18px; margin-right: 4px; border-radius: var(--radius-pill); background: var(--tone-strong); color: var(--surface-1); }
  .done svg { width: 14px; height: 14px; }
  svg { fill: none; stroke: currentColor; stroke-width: 1.9; stroke-linecap: round; stroke-linejoin: round; }
  .agent :global(.how-to) { gap: 3px; margin-right: -6px; }
  .agent :global(.how-to svg) { width: 13px; height: 13px; stroke-width: 1.6; transition: transform var(--timing-move-duration) var(--timing-ease); }
  .agent :global(.how-to[aria-expanded="true"] svg) { transform: rotate(180deg); }
  .runs { display: inline-flex; align-items: center; gap: 6px; color: var(--tone-secondary); font: 13px/20px var(--font-ui); white-space: nowrap; }
  .reason { color: var(--tone-secondary); }
  .more { overflow: hidden; }
  .more > div { padding: 0 14px 12px 50px; }
  p { margin: 0; }
  .more p { margin-bottom: 10px; color: var(--tone-secondary); font: 14px/21px var(--font-ui); text-wrap: pretty; overflow-wrap: anywhere; }
  .do { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
  @media (prefers-reduced-motion: reduce) { .agent :global(.how-to svg) { transition: none; } }
</style>
