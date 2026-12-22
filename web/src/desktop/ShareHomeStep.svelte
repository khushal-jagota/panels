<script lang="ts" module>
  /** The setup's main button while this step shows, or null for none. `changed`: no way back.
   *  `leaves`: the person can choose another server instead. */
  export type ShareHomeAction = { label: string; busy: boolean; changed: boolean; leaves: boolean; run: () => void } | null;
</script>

<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import { desktopBridge } from "./bridge";
  import type { HomeRename, HomeSharingPurpose, HomeSharingResult } from "../../../desktop/src/bridge";

  /**
   * Share the home on this Mac through Tailscale Serve. Show it after the Tailscale step. The
   * person starts it here, on the setup page, because a script in an artifact can open this page
   * but cannot click in it. A run that already changed the home continues at once. When it ends,
   * the app opens the screens again at the home's Tailscale address, so this step never says done.
   * Only after a new name of this Mac does it stay, to say what the other devices need.
   */
  let { purpose, resuming, rename, action = $bindable(null) }: { purpose: HomeSharingPurpose; resuming: boolean; rename?: HomeRename; action?: ShareHomeAction } = $props();

  let running = $state(false);
  let started = $state(false);
  let result = $state.raw<HomeSharingResult | null>(null);
  // Sharing can also find a new name on its way.
  const question = $derived(running ? undefined : result === null ? rename : result?.kind === "renamed" ? result.rename : undefined);
  const renaming = $derived((purpose === "rename" && result?.kind !== "moved") || question !== undefined);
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
    result = problem ? { kind: "problem", problem } : null;
    running = problem === "";
  }

  async function openMoved(): Promise<void> {
    if (running || result?.kind !== "moved") return;
    running = true;
    try {
      const opened = await desktopBridge().useServerAddress(result.address);
      if (!opened.ok) result = { kind: "problem", problem: opened.problem };
    }
    catch { result = { kind: "problem", problem: "The app could not connect. Try again." }; }
    finally { running = false; }
  }

  $effect(() => {
    if (question) {
      const accepted = question;
      action = { label: "Use the new name", busy: false, changed: result?.kind === "renamed", leaves: true, run: () => void useNewName(accepted) };
    } else if (result?.kind === "moved") action = { label: "Open it there", busy: running, changed: false, leaves: false, run: () => void openMoved() };
    else if (renaming && result?.kind === "shared") action = { label: "Open Regular Staff", busy: false, changed: true, leaves: false, run: () => void desktopBridge().returnToServer() };
    else if (rename) action = { label: "Try again", busy: running, changed: false, leaves: !running, run: () => void useNewName(rename) };
    else action = { leaves: false, label: started ? "Try again" : "Turn on sharing", busy: running, changed: continuing || (result !== null && "changed" in result && result.changed === true), run: () => void share() };
  });
  onMount(() => { if (resuming) void share(false); });
  onDestroy(() => { action = null; });
</script>

<div class="mark" aria-hidden="true">
  <svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="14" cy="6.5" r="2.6" /><circle cx="6.5" cy="20" r="2.6" /><circle cx="21.5" cy="20" r="2.6" /><path d="M12.7 8.8L7.8 17.7M15.3 8.8l4.9 8.9M9.1 20h9.8" /></svg>
</div>
{#if renaming && result?.kind === "shared"}
  <h1 id="setup-title">Regular Staff uses the new name</h1>
  <p class="lead">Its address is now <b>{result.address}</b>. Your other devices need it too:</p>
  <ul>
    <li>iPhone: scan the code in Settings, Add iPhone again.</li>
    <li>Another Mac with the app: choose Change server address in the menu.</li>
    <li>Browser: open the new address.</li>
  </ul>
{:else if question}
  {@const [before, after] = names(question)}
  <h1 id="setup-title">This Mac has a new name in Tailscale</h1>
  <p class="lead">It was <b>{before}</b> and is now <b>{after}</b>. Regular Staff must use the new name before it works again. It restarts once, which takes about a minute. Your iPhone, browsers and other computers then need the new address.</p>
{:else if renaming}
  <h1 id="setup-title">This Mac has a new name in Tailscale</h1>
  <p class="lead">Regular Staff takes the new name and restarts once, which takes about a minute.</p>
{:else}
<h1 id="setup-title">Share Regular Staff with {devices}</h1>
<p class="lead">{purpose === "iphone" ? "Your iPhone reaches" : "Your other computers reach"} this Mac through Tailscale. Only devices signed in to your Tailscale account get in. Regular Staff restarts once, which takes about a minute.</p>
{/if}
{#if result?.kind === "https-off"}
  <p class="problem" role="alert">Your Tailscale account needs MagicDNS and HTTPS certificates. Turn both on in <a href={result.settings} target="_blank" rel="noreferrer">Tailscale’s DNS settings</a>, then try again.</p>
{:else if result?.kind === "moved"}
  <p class="lead" role="status">Regular Staff moved from this Mac to <b>{result.address}</b>. Share it from there.</p>
{:else if result?.kind === "problem"}
  <p class="problem" role="alert">{result.problem}</p>
{:else if started && !question && !(renaming && result?.kind === "shared")}
  <div class="wait" role="status"><i class="spinner" aria-hidden="true"></i>{renaming ? "Setting up the new name…" : "Setting up sharing…"}</div>
{/if}

<style>
  .mark { width: var(--setup-icon-size); height: var(--setup-icon-size); border-radius: var(--setup-icon-radius); background: #1f1f1f; box-shadow: inset 0 0 0 1px rgb(255 255 255 / 8%); color: #fff; display: grid; place-items: center; margin-bottom: var(--space-5); }
  .mark svg { width: 55%; height: 55%; }
  h1 { font-size: var(--type-page-title); font-weight: var(--weight-page-title); color: var(--tone-strong); margin: 0; letter-spacing: -.01em; line-height: 1.25; }
  .lead { color: var(--tone-secondary); margin: var(--space-2) 0 0; }
  .lead b { font-weight: var(--weight-small); color: var(--tone-primary); overflow-wrap: anywhere; }
  ul { margin: var(--space-4) 0 0; padding-left: var(--space-5); color: var(--tone-secondary); display: grid; gap: var(--space-2); }
  .wait { display: flex; align-items: center; gap: var(--space-3); margin-top: var(--space-5); padding: var(--space-3) var(--space-4); border-radius: var(--radius-md); background: var(--surface-2); color: var(--tone-secondary); font-size: var(--type-row); }
  .spinner { flex: none; width: var(--type-body); height: var(--type-body); border: var(--border-strong) solid currentColor; border-right-color: transparent; border-radius: var(--radius-pill); animation: panels-spin var(--motion-loop-spin) linear infinite; }
  .problem { margin: var(--space-5) 0 0; color: var(--accent-error); font-size: var(--type-small); font-weight: var(--weight-small); overflow-wrap: anywhere; }
  .problem a { color: inherit; text-underline-offset: .2em; }
  @media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
</style>
