<script lang="ts" module>
  import { desktopBridge } from "./bridge";

  /** Whether this Mac app can look for a home on Tailscale. Apps before bridge version 5 cannot. */
  export function canFindHome(): boolean {
    return typeof desktopBridge().findTailscaleHomes === "function";
  }
</script>

<script lang="ts">
  import { onDestroy, onMount, untrack } from "svelte";
  import OfficeLine from "../components/office/OfficeLine.svelte";
  import OfficeStep from "../components/office/OfficeStep.svelte";
  import { goBack } from "../components/office/stepBack";
  import type { TailscaleHome, TailscaleHomeSearch } from "../../../desktop/src/bridge";

  /**
   * Find the person's Regular Staff on this Mac's Tailscale account, and connect with one tap.
   * Show it after the Tailscale step. It looks again every few seconds until it finds a home.
   * `onaddress` opens the address form, the way on when nothing is found.
   */
<<<<<<< HEAD
  let { connecting = $bindable(false), found, onasks, onaddress, onback, oncancel }: {
    connecting?: boolean;
    /** Homes that setup already found. The step then shows them, and does not look. */
    found?: TailscaleHome[];
    /** Setup asks if agents work on this Mac too, before the app opens the home. */
    onasks?: () => void;
=======
  let { connecting = $bindable(false), found, onpass, onaddress, onback, oncancel }: {
    connecting?: boolean;
    /** Homes that setup already found. The step then shows them, and does not look. */
    found?: TailscaleHome[];
    /** "It is not mine". Without it, that button goes back. */
    onpass?: () => void;
>>>>>>> ticket/t_1pvkz5m6-2-server-screens
    onaddress?: () => void;
    onback: () => void;
    oncancel?: () => void;
  } = $props();

  const LOOK_AGAIN_MS = 3000;
  let search = $state<TailscaleHomeSearch | null>(untrack(() => found) ? { kind: "searched", account: "", homes: untrack(() => found)! } : null);
  // The chosen home's address. Svelte wraps state objects, so homes compare by address.
  let chosen = $state<string | null>(untrack(() => found)?.[0]?.address ?? null);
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
      const result = await desktopBridge().useServerAddress(chosen, false, onasks !== undefined);
      if (result.ok && result.asksThisMac) onasks?.();
      if (!result.ok) {
        problem = result.problem;
        // One more press opens the new address.
        if (result.movedTo) chosen = result.movedTo;
      }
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

  onMount(() => { if (!found) void look(); });
  onDestroy(() => { stopped = true; clearTimeout(timer); });
</script>

{#snippet homeCard(home: TailscaleHome)}
  <svg aria-hidden="true" viewBox="0 0 28 28"><rect x="5" y="5" width="18" height="7.5" rx="1.75" /><rect x="5" y="15.5" width="18" height="7.5" rx="1.75" /><path d="M9 8.75h.01M9 19.25h.01" /></svg>
  <b>{home.name}</b>
{/snippet}
{#snippet lookingAndAddress(text: string)}
  <div role="status"><OfficeLine state="runs">{text}</OfficeLine></div>
  <button type="button" class="office-link" onclick={onaddress}>Enter an address</button>
{/snippet}

{#if search?.kind === "searched" && homes.length > 0}
  <OfficeStep name="find" title="Connect to your Regular Staff." lead="Everything stays there, and this Mac shows it." onback={connecting ? undefined : onback}>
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
    {#if problem}<p class="office-problem problem" role="alert">{problem}</p>{/if}
    {#snippet buttons()}
      <button type="button" class="button button--primary" disabled={connecting} onclick={() => void connect()}>{connecting ? "Connecting…" : "Connect"}</button>
      {#if oncancel}<button type="button" class="button button--secondary" disabled={connecting} onclick={oncancel}>Cancel</button>{/if}
      <button type="button" class="office-link" disabled={connecting} onclick={() => onpass ? onpass() : goBack(onback)}>{homes.length === 1 ? "It is not mine" : "None is mine"}</button>
    {/snippet}
  </OfficeStep>
{:else if search?.kind === "searched"}
  {@const account = search.account}
  <OfficeStep name="find" title="No Regular Staff found yet." {onback}>
    {#snippet lead()}This Mac is signed in to Tailscale as <b>{account}</b>.{/snippet}
    <ol class="checks">
      <li>Is the computer with your Regular Staff on, with Tailscale on?</li>
      <li>Is it signed in to Tailscale with the same account as this Mac?</li>
    </ol>
    {#snippet buttons()}
      <button type="button" class="button button--primary" onclick={() => void desktopBridge().openTailscaleApp?.()}>Switch Tailscale account</button>
      {#if oncancel}<button type="button" class="button button--secondary" onclick={oncancel}>Cancel</button>{/if}
    {/snippet}
    {#snippet after()}{@render lookingAndAddress("Regular Staff keeps looking")}{/snippet}
  </OfficeStep>
{:else if search?.kind === "unavailable"}
  <OfficeStep name="find" title="Regular Staff cannot look on Tailscale." lead="This Mac could not read its list of Tailscale devices." {onback}>
    {@render lookingAndAddress("Regular Staff keeps trying")}
    {#snippet buttons()}{#if oncancel}<button type="button" class="button button--secondary" onclick={oncancel}>Cancel</button>{/if}{/snippet}
  </OfficeStep>
{:else}
  <OfficeStep name="find" title="Looking for your Regular Staff." {onback}>
    <div role="status"><OfficeLine state="runs">Looking on your Tailscale</OfficeLine></div>
  </OfficeStep>
{/if}

<style>
  b { color: var(--tone-strong); font-weight: 500; overflow-wrap: anywhere; }
  .homes { display: grid; gap: var(--space-2); }
  .home { display: flex; align-items: center; gap: var(--space-3); box-sizing: border-box; width: 300px; max-width: 100%; padding: var(--space-4); border: 0; border-radius: var(--radius-lg); background: var(--surface-1); color: var(--tone-strong); font: 500 15px/20px var(--font-ui); text-align: left; }
  .homes .home { cursor: pointer; }
  .homes .home[aria-checked="true"] { box-shadow: 0 0 0 2px var(--focus-ring); }
  svg { width: 28px; height: 28px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.5; stroke-linejoin: round; stroke-linecap: round; }
  .problem { margin-top: var(--space-3); }
  .checks { margin: 0; padding-left: 20px; color: var(--tone-primary); font-size: 15px; line-height: 24px; }
</style>
