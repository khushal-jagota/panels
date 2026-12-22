<script lang="ts">
  import { onMount } from "svelte";
  import OfficeLine from "../components/office/OfficeLine.svelte";
  import OfficeStep from "../components/office/OfficeStep.svelte";
  import { desktopBridge } from "./bridge";
  import type { HomeSharingPurpose, HomeSharingResult } from "../../../desktop/src/bridge";

  /**
   * Share the home on this Mac through Tailscale Serve. Show it after the Tailscale step. The
   * person starts it here, on the setup page, because a script in an artifact can open this page
   * but cannot click in it. A run that already changed the home continues at once. When it ends,
   * the app opens the screens again at the home's Tailscale address, so this step never says done.
   */
  let { purpose, resuming, oncancel, canCancel = $bindable(true) }: {
    purpose: HomeSharingPurpose;
    resuming: boolean;
    oncancel: () => void;
    /** False while sharing runs, and after it changed the home: then there is no way back. */
    canCancel?: boolean;
  } = $props();

  let running = $state(false);
  let started = $state(false);
  let result = $state.raw<HomeSharingResult | null>(null);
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

<OfficeStep name="share" title={`Share Regular Staff with ${devices}`}
  lead={`${purpose === "iphone" ? "Your iPhone reaches" : "Your other computers reach"} this Mac through Tailscale. Only devices signed in to your Tailscale account get in. Regular Staff restarts once, which takes about a minute.`}>
  {#if result?.kind === "https-off"}
    <p class="office-problem" role="alert">Your Tailscale account needs MagicDNS and HTTPS certificates. Turn both on in <a href={result.settings} target="_blank" rel="noreferrer">Tailscale’s DNS settings</a>, then try again.</p>
  {:else if result?.kind === "moved"}
    <p class="moved" role="status">Regular Staff moved from this Mac to {result.address}. Share it from there.</p>
  {:else if result?.kind === "problem"}
    <p class="office-problem" role="alert">{result.problem}</p>
  {:else if started}
    <div role="status"><OfficeLine state="runs">Setting up sharing…</OfficeLine></div>
  {/if}
  {#snippet buttons()}
    {#if result?.kind === "moved"}
      {@const address = result.address}
      <button type="button" class="button button--primary" disabled={running} onclick={() => void openMoved(address)}>{running ? "Connecting…" : "Open it there"}</button>
    {:else if !running}<button type="button" class="button button--primary" onclick={() => void share()}>{started ? "Try again" : "Turn on sharing"}</button>{/if}
    {#if canCancel}<button type="button" class="button button--secondary" onclick={oncancel}>{purpose === "iphone" ? "Not now" : "Cancel"}</button>{/if}
  {/snippet}
</OfficeStep>

<style>
  .moved { margin: 0; color: var(--tone-primary); font-size: 16px; line-height: 24px; overflow-wrap: anywhere; }
</style>
