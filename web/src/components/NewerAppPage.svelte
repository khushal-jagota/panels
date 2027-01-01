<script lang="ts">
  import { onMount } from "svelte";
  import { desktopBridge } from "../desktop/bridge";
  import { fetchJson } from "../lib/api";
  import { retryChangeStream } from "../lib/changeStream";
  import Button from "./Button.svelte";

  /* The home answers only a newer app, so no page of the home can open here. */
  let { canUpdate, openUpdatePage, error = null }: {
    canUpdate: boolean;
    /** For an app that cannot install from this page. */
    openUpdatePage: () => Promise<void>;
    error?: string | null;
  } = $props();
  const HOME_CHECK_MS = 15_000;
  const bridge = desktopBridge();
  let panel: HTMLDialogElement;
  let needs = $state<string | null>(null);
  let problem = $state<string | null>(null);
  let updating = $state(false);
  const shownProblem = $derived(problem ?? error);

  async function update(): Promise<void> {
    if (updating) return;
    updating = true;
    problem = null;
    try {
      if (!bridge.updateForHome) return void await openUpdatePage();
      problem = (await bridge.updateForHome(true)).problem;
      // Without a problem the app restarts now, and the button stays as it is.
      if (problem === null) return;
    } catch { problem = "Regular Staff could not start the update."; }
    finally { if (problem !== null || !bridge.updateForHome) updating = false; }
  }

  /** A home that goes back to its earlier version accepts this app again. */
  async function askHome(): Promise<void> {
    if (updating) return;
    const [meta, connection] = await Promise.all([
      fetchJson<{ compatibility?: { desktop_shell?: { minimum_bridge_version?: number } } }>("/api/meta"), bridge.liveConnection()]);
    const asked = meta.compatibility?.desktop_shell?.minimum_bridge_version;
    if (asked !== undefined && connection && (connection.identity.bridge_version ?? 0) >= asked) retryChangeStream();
  }

  onMount(() => {
    panel.showModal();
    if (canUpdate) void bridge.updateForHome?.(false).then(view => { needs = view.needs; }).catch(() => {});
    const timer = window.setInterval(() => { void askHome().catch(() => {}); }, HOME_CHECK_MS);
    return () => window.clearInterval(timer);
  });
</script>

<dialog class="newer-app" bind:this={panel} data-newer-app aria-labelledby="newer-app-title" aria-describedby="newer-app-line" oncancel={event => event.preventDefault()}>
  <div class="drag" aria-hidden="true"></div>
  <div class="sheet"><div class="column">
    {#if canUpdate}
      <h1 id="newer-app-title">One more small update</h1>
      <p id="newer-app-line">Your work is safe. Update once more to open it.{#if needs} {needs}{/if}</p>
      {#if shownProblem && !updating}<p class="problem" role="alert">{shownProblem}</p>{/if}
      <Button variant="primary" class="button--main" disabled={updating} aria-busy={updating} onclick={() => void update()}>
        {#if updating}<span class="spinner" aria-hidden="true"></span>Updating…{:else}{shownProblem ? "Try again" : "Update"}{/if}
      </Button>
    {:else}
      <h1 id="newer-app-title">Open Regular Staff in a browser</h1>
      <p id="newer-app-line">This app cannot open the newer screens from your home.</p>
    {/if}
  </div></div>
</dialog>

<style>
  .newer-app { position: fixed; inset: 0; width: 100%; height: 100dvh; max-width: none; max-height: none; margin: 0; padding: 0; border: 0; background: var(--light-theme-colour-steel-deep, var(--colour-steel-deep)); color: var(--text-default); outline: none; }
  .newer-app::backdrop { background: transparent; }
  .drag { display: none; }
  :global(:root[data-desktop-window]) .drag { display: block; position: absolute; inset: 0 0 auto; z-index: 1; height: var(--window-top-row); -webkit-app-region: drag; }
  .sheet { position: absolute; inset: var(--stage-gap); display: grid; overflow: auto; border-radius: var(--radius-lg); background: var(--surface-1); }
  .column { width: min(var(--page-measure), 100%); margin: auto; padding: var(--space-6) var(--page-gutter); box-sizing: border-box; text-align: center; }
  h1 { margin: 0; font-size: var(--type-review-hero-compact); line-height: 1.1; letter-spacing: var(--tracking-review-hero); font-weight: 700; color: var(--tone-strong); }
  p { margin: var(--space-3) 0 0; color: var(--tone-secondary); overflow-wrap: anywhere; }
  .problem { color: var(--tone-strong); }
  .column :global(.button) { margin-top: var(--space-6); }
  .spinner { flex: none; width: 12px; height: 12px; box-sizing: border-box; border: 1.5px solid currentColor; border-right-color: transparent; border-radius: var(--radius-pill); animation: regular-staff-spin var(--motion-loop-spin) linear infinite; }
  @media (max-width: 720px) { .sheet { inset: 0; border-radius: 0; } }
  @media (prefers-reduced-motion: reduce) { .spinner { animation: none; } }
</style>
