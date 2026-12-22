<script lang="ts" module>
  import { desktopBridge } from "./bridge";

  /** Tailscale's page in the Mac App Store app. It shows Open when Tailscale is already installed. */
  export const TAILSCALE_APP_STORE = "macappstore://apps.apple.com/app/id1475387142";

  /** Whether Tailscale is on. An app without the check reports on, so its setup goes on as before. */
  async function tailscaleIsOn(): Promise<boolean> {
    const check = desktopBridge().tailscaleIsOn;
    if (!check) return true;
    try { return await check(); } catch { return false; }
  }

  /** Whether setup must show this step: true when this Mac has no Tailscale that is on. */
  export async function tailscaleStepNeeded(): Promise<boolean> {
    return !await tailscaleIsOn();
  }
</script>

<script lang="ts">
  import { onDestroy, onMount } from "svelte";

  /**
   * The "Get Tailscale" step. Show it only after `tailscaleStepNeeded()` says so. It asks again
   * every two seconds and calls `onready` by itself, a moment after Tailscale is on.
   * `purpose` is "server" when this Mac reaches a server, "join" when it joins a Regular
   * Staff that the person already uses, and "share" when other devices will reach this Mac.
   */
  let { purpose, onready }: { purpose: "server" | "join" | "share"; onready: () => void } = $props();

  const CHECK_EVERY_MS = 2000;
  const SHOW_ON_MS = 1200;
  let on = $state(false);
  let guideOpen = $state(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const steps = $derived([
    "Get Tailscale from the App Store, and open it.",
    purpose === "join" ? "Sign in with the account that your other devices use." : "Sign in, or make a free account.",
    "Click Allow when your Mac asks to add a VPN. Tailscale uses it only to link your devices.",
  ]);

  async function check(): Promise<void> {
    const result = await tailscaleIsOn();
    if (stopped) return;
    if (result) {
      on = true;
      timer = setTimeout(onready, SHOW_ON_MS);
    } else timer = setTimeout(check, CHECK_EVERY_MS);
  }
  onMount(() => { timer = setTimeout(check, CHECK_EVERY_MS); });
  onDestroy(() => { stopped = true; clearTimeout(timer); });
</script>

<div class="mark" aria-hidden="true">
  <svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="14" cy="6.5" r="2.6" /><circle cx="6.5" cy="20" r="2.6" /><circle cx="21.5" cy="20" r="2.6" /><path d="M12.7 8.8L7.8 17.7M15.3 8.8l4.9 8.9M9.1 20h9.8" /></svg>
</div>
<h1 id="setup-title">Get Tailscale</h1>
<p class="lead">
  {purpose === "join"
    ? "This Mac finds your Regular Staff through Tailscale, a free app that links your own devices privately. Sign in with the same account as your other devices."
    : purpose === "share"
      ? "Your other devices reach this Mac through Tailscale, a free app that links your own devices privately. They all need it, so start on this Mac."
      : "This Mac reaches your server through Tailscale, a free app that links your own devices privately."}
  It will ask to add a VPN: that is how Tailscale links your devices. Click Allow.
</p>
{#if !on}
  <a class="button button--primary button--main get" href={TAILSCALE_APP_STORE} target="_blank" rel="noreferrer">Get Tailscale</a>
{/if}
<div class="wait" class:on role="status">
  {#if on}
    <i class="done" aria-hidden="true"><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.5l2.5 2.5 4.5-5.5" /></svg></i>Tailscale is on
  {:else}
    <i class="spinner" aria-hidden="true"></i>Regular Staff is waiting, and carries on by itself when Tailscale is on.
  {/if}
</div>
{#if !on}
  <button type="button" class="button button--ghost disclose" aria-expanded={guideOpen} aria-controls="tailscale-guide" onclick={() => guideOpen = !guideOpen}>
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M6 4l4 4-4 4" /></svg>How to set up Tailscale
  </button>
  <ol id="tailscale-guide" class="guide" hidden={!guideOpen}>
    {#each steps as step}<li>{step}</li>{/each}
  </ol>
{/if}

<style>
  .mark { width: var(--setup-icon-size); height: var(--setup-icon-size); border-radius: var(--setup-icon-radius); background: var(--button-primary-fill); box-shadow: var(--setup-icon-shadow); color: var(--button-primary-ink); display: grid; place-items: center; margin-bottom: var(--space-5); }
  .mark svg { width: 55%; height: 55%; }
  h1 { font-size: var(--type-page-title); font-weight: var(--weight-page-title); color: var(--tone-strong); margin: 0; letter-spacing: -.01em; line-height: 1.25; }
  .lead { color: var(--tone-secondary); margin: var(--space-2) 0 0; }
  .get { display: inline-flex; align-items: center; justify-content: center; margin-top: var(--space-5); min-width: var(--setup-button-min-width); height: var(--button-main-height); text-decoration: none; }
  .wait { display: flex; align-items: center; gap: var(--space-3); margin-top: var(--space-5); padding: var(--space-3) var(--space-4); border-radius: var(--radius-md); background: var(--surface-2); color: var(--tone-secondary); font-size: var(--type-row); }
  .wait.on { color: var(--tone-strong); }
  .done { width: var(--setup-tick-size); height: var(--setup-tick-size); border-radius: var(--radius-pill); background: var(--accent-done); color: var(--surface-1); display: grid; place-items: center; flex: none; }
  .done svg { width: var(--setup-tick-glyph-size); height: var(--setup-tick-glyph-size); }
  .spinner { flex: none; width: var(--type-body); height: var(--type-body); border: var(--border-strong) solid currentColor; border-right-color: transparent; border-radius: var(--radius-pill); animation: panels-spin var(--motion-loop-spin) linear infinite; }
  .disclose { margin-left: calc(-1 * var(--button-pad-x)); margin-top: var(--space-3); }
  .disclose svg { transition: transform var(--motion-base) var(--motion-ease); }
  .disclose[aria-expanded="true"] svg { transform: rotate(90deg); }
  .guide { margin: var(--space-2) 0 0; padding: var(--space-4) var(--space-5) var(--space-4) calc(var(--space-5) + var(--space-3)); background: var(--surface-recessed); box-shadow: var(--setup-inset-shadow); border-radius: var(--radius-md); color: var(--tone-primary); font-size: var(--type-row); line-height: 1.55; }
  .guide[hidden] { display: none; }
  .guide li + li { margin-top: var(--space-1); }
  .guide li::marker { color: var(--tone-tertiary); }
  @media (prefers-reduced-motion: reduce) { .spinner { animation: none; } .disclose svg { transition: none; } }
</style>
