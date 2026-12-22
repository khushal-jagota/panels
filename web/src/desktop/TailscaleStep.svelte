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
  import OfficeLine from "../components/office/OfficeLine.svelte";
  import OfficeStep from "../components/office/OfficeStep.svelte";
  import { fold } from "../lib/motion/fold";

  /**
   * The "Get Tailscale" step. Show it only after `tailscaleStepNeeded()` says so. It asks again
   * every two seconds and calls `onready` by itself, a moment after Tailscale is on.
   * `purpose` is "server" when this Mac reaches a server, "join" when it joins a Regular
   * Staff that the person already uses. With "iphone" and "computer", that device will reach this Mac.
   */
  let { name, purpose, onready, onback, oncancel }: {
    name: string;
    purpose: "server" | "join" | "iphone" | "computer";
    onready: () => void;
    onback?: () => void;
    oncancel?: () => void;
  } = $props();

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
  const words = {
    server: ["Connect to your server.", "This Mac reaches it through Tailscale, a free app."],
    join: ["Find your Regular Staff.", "Your Macs reach it through Tailscale, a free app. Sign in with the account that you use there."],
    iphone: ["Connect your iPhone.", "It reaches this Mac through Tailscale, a free app. Put it on both, and start with this Mac."],
    computer: ["Get Tailscale", "Your other devices reach this Mac through Tailscale, a free app that links your own devices privately. They all need it, so start on this Mac."],
  };

  async function check(): Promise<void> {
    const result = await tailscaleIsOn();
    if (stopped) return;
    if (result) {
      on = true;
      timer = setTimeout(onready, SHOW_ON_MS);
    } else timer = setTimeout(check, CHECK_EVERY_MS);
  }
  /** Tailscale can come on while this step leaves. It must not go forward then. */
  const back = $derived(onback && (() => { stopped = true; clearTimeout(timer); onback(); }));
  onMount(() => { timer = setTimeout(check, CHECK_EVERY_MS); });
  onDestroy(() => { stopped = true; clearTimeout(timer); });
</script>

<OfficeStep {name} title={words[purpose][0]!} lead={words[purpose][1]} onback={back}>
  {#snippet buttons()}
    {#if !on}
      <a class="button button--primary" href={TAILSCALE_APP_STORE} target="_blank" rel="noreferrer">Get Tailscale</a>
      {#if oncancel}<button type="button" class="button button--secondary" onclick={oncancel}>{purpose === "iphone" ? "Not now" : "Cancel"}</button>{/if}
    {/if}
  {/snippet}
  {#snippet after()}
    <div role="status"><OfficeLine state={on ? "done" : "runs"}>{on ? "Tailscale is on" : "Waiting for Tailscale"}</OfficeLine></div>
    {#if !on}
      <button type="button" class="office-link" aria-expanded={guideOpen} aria-controls="tailscale-guide" onclick={() => guideOpen = !guideOpen}>How to set up Tailscale</button>
      <div class="guide" inert={!guideOpen} use:fold={{ open: guideOpen }}>
        <ol id="tailscale-guide">{#each steps as step}<li>{step}</li>{/each}</ol>
      </div>
    {/if}
  {/snippet}
</OfficeStep>

<style>
  .guide { overflow: hidden; }
  ol { margin: 0; padding: var(--space-2) 0 0 20px; color: var(--tone-secondary); font-size: var(--type-small); line-height: 22px; }
</style>
