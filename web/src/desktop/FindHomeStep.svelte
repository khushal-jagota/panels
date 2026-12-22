<script lang="ts" module>
  import { desktopBridge } from "./bridge";

  /** Whether this Mac app can look for a home on Tailscale. Apps before bridge version 5 cannot. */
  export function canFindHome(): boolean {
    return typeof desktopBridge().findTailscaleHomes === "function";
  }

  /** The setup's main button while this step shows, or null for none. */
  export type FindHomeAction = { label: string; busy: boolean; run: () => void } | null;
</script>

<script lang="ts">
  import { onDestroy, onMount, tick } from "svelte";
  import type { TailscaleHome, TailscaleHomeSearch } from "../../../desktop/src/bridge";

  /**
   * Find the person's Regular Staff on this Mac's Tailscale account, and connect with one tap.
   * Show it after the Tailscale step. It looks again every few seconds until it finds a home.
   * `onseparate` goes back to start a separate Regular Staff, and `onaddress` opens the address form.
   */
  let { action = $bindable(null), onseparate, onaddress }: {
    action?: FindHomeAction;
    onseparate: () => void;
    onaddress: () => void;
  } = $props();

  const LOOK_AGAIN_MS = 3000;
  let search = $state<TailscaleHomeSearch | null>(null);
  // The chosen home's address. Svelte wraps state objects, so homes compare by address.
  let chosen = $state<string | null>(null);
  let connecting = $state(false);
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
      await tick();
      document.querySelector<HTMLElement>('[data-step] [role="radio"][aria-checked="true"], .assist-bar .button--primary')?.focus({ preventScroll: true });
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

  $effect(() => {
    action = homes.length > 0 ? { label: "Connect", busy: connecting, run: () => void connect() }
      : search?.kind === "searched" ? { label: "Switch Tailscale account", busy: false, run: () => void desktopBridge().openTailscaleApp?.() }
      : search?.kind === "unavailable" ? { label: "Enter the address", busy: false, run: onaddress }
      : null;
  });
  onMount(() => { void look(); });
  onDestroy(() => { stopped = true; clearTimeout(timer); action = null; });
</script>

{#snippet tailscaleMark()}
  <div class="ts-mark" aria-hidden="true">
    <svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="14" cy="6.5" r="2.6" /><circle cx="6.5" cy="20" r="2.6" /><circle cx="21.5" cy="20" r="2.6" /><path d="M12.7 8.8L7.8 17.7M15.3 8.8l4.9 8.9M9.1 20h9.8" /></svg>
  </div>
{/snippet}
{#snippet homeCard(home: TailscaleHome)}
  <svg class="glyph" aria-hidden="true" viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="4" y="5" width="20" height="7" rx="1.75" /><rect x="4" y="16" width="20" height="7" rx="1.75" /><path d="M8.5 8.5h.01M8.5 19.5h.01" stroke-width="2.2" stroke-linecap="round" /></svg>
  <span class="name">{home.name}<span>Your Regular Staff lives here</span></span>
{/snippet}

{#if search?.kind === "searched" && homes.length > 0}
  <h1 id="setup-title">Connect this Mac to your Regular Staff?</h1>
  <p class="lead">Found {homes.length === 1 ? "" : `${homes.length} `}on Tailscale, signed in as <b>{search.account}</b>.{homes.length > 1 ? " Choose one." : ""}</p>
  {#if homes.length === 1}
    <div class="home">{@render homeCard(homes[0]!)}</div>
  {:else}
    <div class="homes" role="radiogroup" aria-labelledby="setup-title">
      {#each homes as home, index (home.address)}
        <button type="button" class="home" role="radio" aria-checked={chosen === home.address} tabindex={chosen === home.address ? 0 : -1}
          onclick={() => chosen = home.address} ondblclick={() => { chosen = home.address; void connect(); }} onkeydown={event => homeKeys(event, index)}>
          {@render homeCard(home)}
        </button>
      {/each}
    </div>
  {/if}
  <p class="small">Your conversations and work stay there. This Mac shows them.</p>
  {#if problem}<p class="problem" role="alert">{problem}</p>{/if}
  <p class="after"><button type="button" class="inline-link" disabled={connecting} onclick={onseparate}>Not yours? Start a separate Regular Staff here</button></p>
{:else if search?.kind === "searched"}
  {@render tailscaleMark()}
  <h1 id="setup-title">No Regular Staff found yet</h1>
  <p class="lead">This Mac is signed in to Tailscale as <b>{search.account}</b>. Nothing found there yet.</p>
  <ol class="checks">
    <li>Is the computer with your Regular Staff on, with Tailscale on?</li>
    <li>Is it signed in to Tailscale with the same account as this Mac?</li>
  </ol>
  <div class="wait" role="status"><i class="spinner" aria-hidden="true"></i>Regular Staff keeps looking</div>
  <p class="after"><button type="button" class="inline-link" onclick={onseparate}>Start a separate Regular Staff here instead</button></p>
{:else if search?.kind === "unavailable"}
  {@render tailscaleMark()}
  <h1 id="setup-title">Regular Staff cannot look on Tailscale</h1>
  <p class="lead">This Mac could not read its list of Tailscale devices. Enter your server’s Tailscale address instead.</p>
  <div class="wait" role="status"><i class="spinner" aria-hidden="true"></i>Regular Staff keeps trying</div>
  <p class="after"><button type="button" class="inline-link" onclick={onseparate}>Start a separate Regular Staff here instead</button></p>
{:else}
  {@render tailscaleMark()}
  <h1 id="setup-title">Looking for your Regular Staff</h1>
  <div class="wait" role="status"><i class="spinner" aria-hidden="true"></i>Looking on your Tailscale</div>
{/if}

<style>
  .ts-mark { width: var(--setup-icon-size); height: var(--setup-icon-size); border-radius: var(--setup-icon-radius); background: #1f1f1f; box-shadow: inset 0 0 0 1px rgb(255 255 255 / 8%); color: #fff; display: grid; place-items: center; margin-bottom: var(--space-5); }
  .ts-mark svg { width: 55%; height: 55%; }
  h1 { font-size: var(--type-page-title); font-weight: var(--weight-page-title); color: var(--tone-strong); margin: 0; letter-spacing: -.01em; line-height: 1.25; }
  .lead { color: var(--tone-secondary); margin: var(--space-2) 0 0; }
  .lead b { font-weight: var(--weight-small); color: var(--tone-primary); overflow-wrap: anywhere; }
  .homes { display: grid; gap: var(--space-2); margin-top: var(--space-5); }
  .home { display: flex; align-items: center; gap: var(--space-3); width: 100%; margin-top: var(--space-5); padding: var(--space-4); border: 0; border-radius: var(--radius-lg); background: var(--surface-2); color: var(--tone-strong); font: inherit; text-align: left; }
  .homes .home { margin-top: 0; cursor: pointer; transition: background-color var(--motion-fast) var(--motion-ease); }
  .home:not([aria-checked="true"], :hover, :active, [data-key]) { box-shadow: var(--page-card-lift); }
  @media not all and (hover:hover) and (pointer:fine) and (min-width:721px) { .homes .home:hover { background: var(--surface-hover); } }
  .homes .home[aria-checked="true"] { background: var(--surface-selected); }
  .glyph { width: 28px; height: 28px; flex: none; color: var(--tone-strong); }
  .name { display: flex; flex-direction: column; font-weight: var(--weight-page-section); overflow-wrap: anywhere; }
  .name span { color: var(--tone-tertiary); font-size: var(--type-small); font-weight: var(--weight-small); }
  .small { font-size: var(--type-small); font-weight: var(--weight-small); color: var(--tone-tertiary); margin: var(--space-3) 0 0; }
  .problem { color: var(--accent-error); font-size: var(--type-small); font-weight: var(--weight-small); margin: var(--space-2) 0 0; overflow-wrap: anywhere; }
  .checks { margin: var(--space-5) 0 0; padding: var(--space-4) var(--space-5) var(--space-4) calc(var(--space-5) + 14px); background: var(--surface-recessed); box-shadow: var(--setup-inset-shadow); border-radius: var(--radius-md); color: var(--tone-primary); font-size: var(--type-row); line-height: 1.55; }
  .checks li + li { margin-top: 6px; }
  .checks li::marker { color: var(--tone-tertiary); }
  .wait { display: flex; align-items: center; gap: var(--space-3); margin-top: var(--space-5); padding: var(--space-3) var(--space-4); border-radius: var(--radius-md); background: var(--surface-2); color: var(--tone-secondary); font-size: var(--type-row); }
  .spinner { flex: none; width: var(--type-body); height: var(--type-body); border: var(--border-strong) solid currentColor; border-right-color: transparent; border-radius: var(--radius-pill); animation: panels-spin var(--motion-loop-spin) linear infinite; }
  .after { margin: var(--space-5) 0 0; }
  .inline-link { font: inherit; font-size: var(--type-small); color: var(--accent-text); background: none; border: 0; padding: 0; cursor: pointer; }
  .inline-link:hover { text-decoration: underline; }
  @media (prefers-reduced-motion: reduce) { .spinner { animation: none; } .homes .home { transition: none; } }
</style>
