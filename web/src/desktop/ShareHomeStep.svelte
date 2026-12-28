<script lang="ts">
  import { computer } from "./computer";
  import { onMount } from "svelte";
  import OfficeLine from "../components/office/OfficeLine.svelte";
  import OfficeStep from "../components/office/OfficeStep.svelte";
  import { desktopBridge } from "./bridge";
  import type { HomeRename, HomeSharingPurpose, HomeSharingResult } from "../../../desktop/src/bridge";

  /**
   * Share the home on this Mac through Tailscale Serve. Show it after the Tailscale step. The
   * person starts it here, on the setup page, because a script in an artifact can open this page
   * but cannot click in it. A run that already changed the home continues at once. When it ends,
   * the app opens the screens again at the home's Tailscale address, so this step never says done.
   * Only after a new name of this Mac does it stay, to say what the other devices need.
   */
  let { purpose, resuming, rename, onleave, oncancel, canCancel = $bindable(true) }: {
    purpose: HomeSharingPurpose;
    resuming: boolean;
    /** This Mac has a new name in Tailscale, and the home must take it first. */
    rename?: HomeRename;
    /** The person chooses another server instead of the new name. */
    onleave: () => void;
    oncancel?: () => void;
    /** False while sharing runs, and after it changed the home: then there is no way back. */
    canCancel?: boolean;
  } = $props();

  let running = $state(false);
  let started = $state(false);
  let result = $state.raw<HomeSharingResult | null>(null);
  // Sharing can also find a new name on its way.
  const question = $derived(running ? undefined : result === null ? rename : result.kind === "renamed" ? result.rename : undefined);
  const renaming = $derived(purpose === "rename" || rename !== undefined || question !== undefined);
  /** The short names, or the full ones when only the rest changed. */
  const names = ({ from, to }: HomeRename): string[] => {
    const hosts = [from, to].map((address) => new URL(address).host);
    const short = hosts.map((host) => host.split(".")[0]!);
    return short[0] === short[1] ? hosts : short;
  };
  const devices = $derived(purpose === "iphone" ? "your iPhone" : "your other computers");

  // A stopped run that never changed the home waits for the person again.
  const continuing = $derived(resuming && result?.kind !== "ask");

  async function share(asked = true): Promise<void> {
    if (running) return;
    running = true;
    started = true;
    result = null;
    try {
      result = await desktopBridge().shareThisHome!(asked);
      if (result.kind === "ask") started = false;
    }
    catch (error) { result = { kind: "problem", problem: (error as Error).message || "The app could not share Regular Staff. Try again." }; }
    finally { running = false; }
  }

  // The app keeps the accepted name and opens this page again, where the sharing continues.
  async function useNewName(accepted: HomeRename): Promise<void> {
    if (running) return;
    running = true;
    started = true;
    result = null;
    let problem = "";
    try {
      const answer = await desktopBridge().useServerAddress(accepted.home, true);
      if (!answer.ok) problem = answer.problem;
    } catch (error) { problem = (error as Error).message || "The app could not use the new name. Try again."; }
    if (problem) { result = { kind: "problem", problem }; running = false; }
  }

  async function openMoved(address: string): Promise<void> {
    if (running) return;
    running = true;
    try {
      const opened = await desktopBridge().useServerAddress(address);
      if (!opened.ok) result = { kind: "problem", problem: opened.problem };
    }
    catch { result = { kind: "problem", problem: "The app could not connect. Try again." }; }
    finally { running = false; }
  }

  $effect(() => { canCancel = !running && (!continuing || result?.kind === "moved") && !(result !== null && "changed" in result && result.changed === true); });
  onMount(() => { if (resuming) void share(false); });
</script>

{#snippet outcome(waiting: string)}
  {#if result?.kind === "https-off"}
    <p class="office-problem" role="alert">Your Tailscale account needs MagicDNS and HTTPS certificates. Turn both on in <a href={result.settings} target="_blank" rel="noreferrer">Tailscale’s DNS settings</a>, then try again.</p>
  {:else if result?.kind === "moved"}
    <p class="moved" role="status">Regular Staff moved from this {computer} to {result.address}. Share it from there.</p>
  {:else if result?.kind === "problem"}
    <p class="office-problem" role="alert">{result.problem}</p>
  {:else if started && !question}
    <div role="status"><OfficeLine state="runs">{waiting}</OfficeLine></div>
  {/if}
{/snippet}
{#snippet openMovedButton(address: string)}
  <button type="button" class="button button--primary" disabled={running} onclick={() => void openMoved(address)}>{running ? "Connecting…" : "Open it there"}</button>
{/snippet}
{#snippet cancelButton()}
  {#if canCancel && oncancel}<button type="button" class="button button--secondary" onclick={oncancel}>{purpose === "iphone" ? "Not now" : "Cancel"}</button>{/if}
{/snippet}

{#if renaming && result?.kind === "shared"}
  {@const address = result.address}
  <OfficeStep name="renamed" title="Regular Staff uses the new name.">
    {#snippet lead()}Its address is now <b>{address}</b>. Your other devices need it too:{/snippet}
    <ul>
      <li>iPhone: scan the code in Settings, Add iPhone again.</li>
      <li>Another {computer} with the app: choose Change server address in the menu.</li>
      <li>Browser: open the new address.</li>
    </ul>
    {#snippet buttons()}<button type="button" class="button button--primary" onclick={() => void desktopBridge().returnToServer()}>Open Regular Staff</button>{/snippet}
  </OfficeStep>
{:else if renaming}
  <OfficeStep name="rename" title={`This ${computer} has a new name in Tailscale.`}>
    {#snippet lead()}
      {#if question}
        {@const [before, after] = names(question)}
        It was <b>{before}</b> and is now <b>{after}</b>. Regular Staff must use the new name before it works again. It restarts once, which takes about a minute. Your iPhone, browsers and other computers then need the new address.
      {:else}Regular Staff takes the new name and restarts once, which takes about a minute.{/if}
    {/snippet}
    {@render outcome("Setting up the new name…")}
    {#snippet buttons()}
      {#if question}
        {@const accepted = question}
        <button type="button" class="button button--primary" onclick={() => void useNewName(accepted)}>Use the new name</button>
      {:else if result?.kind === "moved"}{@render openMovedButton(result.address)}
      {:else if !running}<button type="button" class="button button--primary" onclick={() => void (rename ? useNewName(rename) : share())}>Try again</button>{/if}
      {#if !running && (question || rename)}<button type="button" class="button button--secondary" onclick={onleave}>Use another server</button>{/if}
      {@render cancelButton()}
    {/snippet}
  </OfficeStep>
{:else}
  <OfficeStep name="share" title={`Share Regular Staff with ${devices}`}
    lead={`${purpose === "iphone" ? "Your iPhone reaches" : "Your other computers reach"} this ${computer} through Tailscale. Only devices signed in to your Tailscale account get in. Regular Staff restarts once, which takes about a minute.`}>
    {@render outcome("Setting up sharing…")}
    {#snippet buttons()}
      {#if result?.kind === "moved"}{@render openMovedButton(result.address)}
      {:else if !running}<button type="button" class="button button--primary" onclick={() => void share()}>{started ? "Try again" : "Turn on sharing"}</button>{/if}
      {@render cancelButton()}
    {/snippet}
  </OfficeStep>
{/if}

<style>
  b { color: var(--tone-strong); font-weight: 500; }
  ul { display: grid; gap: var(--space-2); margin: 0; padding-left: 20px; color: var(--tone-primary); font-size: 15px; line-height: 22px; }
  .moved { margin: 0; color: var(--tone-primary); font-size: 16px; line-height: 24px; overflow-wrap: anywhere; }
</style>
