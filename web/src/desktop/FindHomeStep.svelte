<script lang="ts" module>
  import { desktopBridge } from "./bridge";

  /** Whether this Mac app can look for a home on Tailscale. Apps before bridge version 5 cannot. */
  export function canFindHome(): boolean {
    return typeof desktopBridge().findTailscaleHomes === "function";
  }
</script>

<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import OfficeLine from "../components/office/OfficeLine.svelte";
  import OfficeStep from "../components/office/OfficeStep.svelte";
  import { goBack } from "../components/office/stepBack";
  import type { TailscaleHome, TailscaleHomeSearch } from "../../../desktop/src/bridge";

  /**
   * Find the person's Regular Staff on this Mac's Tailscale account, and connect with one tap.
   * Show it after the Tailscale step. It looks again every few seconds until it finds a home.
   * `onseparate` goes back to start a separate Regular Staff, and `onaddress` opens the address form.
   */
  let { connecting = $bindable(false), onseparate, onaddress, onback, oncancel }: {
    connecting?: boolean;
    onseparate: () => void;
    onaddress: () => void;
    onback: () => void;
    oncancel?: () => void;
  } = $props();

  const LOOK_AGAIN_MS = 3000;
  let search = $state<TailscaleHomeSearch | null>(null);
  // The chosen home's address. Svelte wraps state objects, so homes compare by address.
  let chosen = $state<string | null>(null);
  let problem = $state("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const homes = $derived(search?.kind === "searched" ? search.homes : []);

  async function look(): Promise<void> {
    let result: TailscaleHomeSearch;
    try { result = await desktopBridge().findTailscaleHomes!(); } catch { result = { kind: "unavailable" }; }
    if (stopped) return;
    search = result;
    if (result.kind === "searched" && result.homes.length > 0) {
      chosen = result.homes[0]!.address;
    } else timer = setTimeout(() => void look(), LOOK_AGAIN_MS);
  }
  async function connect(): Promise<void> {
    if (!chosen || connecting) return;
    connecting = true;
    problem = "";
    try {
      const result = await desktopBridge().useServerAddress(chosen);
      if (!result.ok) problem = result.problem;
    } catch { problem = "The app could not connect. Try again."; }
    finally { connecting = false; }
  }
  function homeKeys(event: KeyboardEvent, index: number): void {
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(event.key)) return;
    event.preventDefault();
    const next = (index + (["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : homes.length - 1)) % homes.length;
    chosen = homes[next]!.address;
    (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]')[next]?.focus();
  }

  onMount(() => { void look(); });
  onDestroy(() => { stopped = true; clearTimeout(timer); });
</script>

{#snippet homeCard(home: TailscaleHome)}
  <svg aria-hidden="true" viewBox="0 0 28 28"><rect x="5" y="5" width="18" height="7.5" rx="1.75" /><rect x="5" y="15.5" width="18" height="7.5" rx="1.75" /><path d="M9 8.75h.01M9 19.25h.01" /></svg>
  <span class="name">{home.name}<span>Your Regular Staff lives here</span></span>
{/snippet}
{#snippet cancel()}
  {#if oncancel}<button type="button" class="button button--secondary" disabled={connecting} onclick={oncancel}>Cancel</button>{/if}
{/snippet}

{#if search?.kind === "searched" && homes.length > 0}
  {@const account = search.account}
  <OfficeStep name="find" title="Connect this Mac to your Regular Staff?" onback={connecting ? undefined : onback}>
    {#snippet lead()}Found {homes.length === 1 ? "" : `${homes.length} `}on Tailscale, signed in as <b>{account}</b>.{homes.length > 1 ? " Choose one." : ""}{/snippet}
    {#if homes.length === 1}
      <div class="home">{@render homeCard(homes[0]!)}</div>
    {:else}
      <div class="homes" role="radiogroup" aria-label="Your Regular Staff">
        {#each homes as home, index (home.address)}
          <button type="button" class="home" role="radio" aria-checked={chosen === home.address} tabindex={chosen === home.address ? 0 : -1}
            onclick={() => chosen = home.address} ondblclick={() => { chosen = home.address; void connect(); }}
            onkeydown={event => { if (event.key === "Enter") { event.preventDefault(); void connect(); } else homeKeys(event, index); }}>
            {@render homeCard(home)}
          </button>
        {/each}
      </div>
    {/if}
    <p class="small">Your conversations and work stay there. This Mac shows them.</p>
    {#if problem}<p class="office-problem" role="alert">{problem}</p>{/if}
    <button type="button" class="office-link" disabled={connecting} onclick={() => goBack(onseparate)}>Not yours? Start a separate Regular Staff here</button>
    {#snippet buttons()}
      <button type="button" class="button button--primary" disabled={connecting} onclick={() => void connect()}>{connecting ? "Connecting…" : "Connect"}</button>
      {@render cancel()}
    {/snippet}
  </OfficeStep>
{:else if search?.kind === "searched"}
  {@const account = search.account}
  <OfficeStep name="find" title="No Regular Staff found yet" {onback}>
    {#snippet lead()}This Mac is signed in to Tailscale as <b>{account}</b>. Nothing found there yet.{/snippet}
    <ol class="checks">
      <li>Is the computer with your Regular Staff on, with Tailscale on?</li>
      <li>Is it signed in to Tailscale with the same account as this Mac?</li>
    </ol>
    <div role="status"><OfficeLine state="runs">Regular Staff keeps looking</OfficeLine></div>
    <button type="button" class="office-link" onclick={() => goBack(onseparate)}>Start a separate Regular Staff here instead</button>
    {#snippet buttons()}
      <button type="button" class="button button--primary" onclick={() => void desktopBridge().openTailscaleApp?.()}>Switch Tailscale account</button>
      {@render cancel()}
    {/snippet}
  </OfficeStep>
{:else if search?.kind === "unavailable"}
  <OfficeStep name="find" title="Regular Staff cannot look on Tailscale" lead="This Mac could not read its list of Tailscale devices. Enter your server’s Tailscale address instead." {onback}>
    <div role="status"><OfficeLine state="runs">Regular Staff keeps trying</OfficeLine></div>
    <button type="button" class="office-link" onclick={() => goBack(onseparate)}>Start a separate Regular Staff here instead</button>
    {#snippet buttons()}
      <button type="button" class="button button--primary" onclick={onaddress}>Enter the address</button>
      {@render cancel()}
    {/snippet}
  </OfficeStep>
{:else}
  <OfficeStep name="find" title="Looking for your Regular Staff" {onback}>
    <div role="status"><OfficeLine state="runs">Looking on your Tailscale</OfficeLine></div>
  </OfficeStep>
{/if}

<style>
  b { color: var(--tone-strong); font-weight: 500; }
  .homes { display: grid; gap: var(--space-2); }
  .home { display: flex; align-items: center; gap: var(--space-3); box-sizing: border-box; width: 300px; max-width: 100%; padding: var(--space-4); border: 0; border-radius: var(--radius-lg); background: var(--surface-1); color: var(--tone-strong); font: 500 15px/20px var(--font-ui); text-align: left; }
  .homes .home { cursor: pointer; }
  .homes .home[aria-checked="true"] { box-shadow: 0 0 0 2px var(--focus-ring); }
  svg { width: 28px; height: 28px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; }
  .name { display: flex; flex-direction: column; overflow-wrap: anywhere; }
  .name span { color: var(--office-card-secondary); font-size: var(--type-small); font-weight: 400; }
  .small { margin: var(--space-3) 0 0; color: var(--tone-secondary); font-size: var(--type-small); }
  .checks { margin: 0 0 var(--space-3); padding-left: 20px; color: var(--tone-primary); font-size: 15px; line-height: 24px; }
</style>
