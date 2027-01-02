<script lang="ts">
  import { computer } from "../desktop/computer";
  /** Add iPhone, over the app: one code that the iPhone's own Camera scans. The code is a link to
   *  regularstaff.com/connect with this home's Tailscale address after `#`. With the app installed,
   *  the link opens the app, which connects. Without it, the page sends the person to the app, and
   *  the app then opens on its own scanner for this same code. */
  import { renderSVG } from "uqr";
  import { onDestroy, onMount } from "svelte";
  import { fetchJson } from "../lib/api";
  import { copyToClipboard } from "../lib/clipboard";
  import { COPIED_MARK_MS } from "../lib/copiedMark";
  import { addIPhone, canShareHomeHere, homeIsOnThisMac, iPhoneAdded, rememberHomeOnThisMac, startHomeSharing, watchForNewIPhone } from "../lib/iphone/addIPhone.svelte";
  import { iphoneConnectLink, IPHONE_CODE_BORDER, TAILSCALE_GUIDE } from "../../../server/shared/iphoneConnectLink";
  import { desktopBridge } from "../desktop/bridge";
  import Office from "./office/Office.svelte";
  import OfficeLine from "./office/OfficeLine.svelte";
  import OfficeStep from "./office/OfficeStep.svelte";

  let { pictureRoot }: { pictureRoot?: string } = $props();

  type View =
    | { kind: "loading" }
    | { kind: "code"; link: string; svg: string }
    | { kind: "share"; refused: boolean }
    | { kind: "no-address" }
    | { kind: "added"; name: string; onThisMac: boolean }
    | { kind: "error" };

  const TITLE = "Connect your iPhone.";
  const continues = addIPhone.phase === "continues";
  let view = $state.raw<View>({ kind: "loading" });
  let sent = $state<"" | "copied" | "failed">("");
  let sentTimer: ReturnType<typeof setTimeout> | undefined;
  let stopWatching: (() => void) | undefined;
  let closed = false;

  function modal(dialog: HTMLDialogElement) { dialog.showModal(); }
  function close(): void {
    if (closed) return;
    closed = true;
    stopWatching?.();
    if (view.kind === "added") iPhoneAdded(view.name);
    document.documentElement.removeAttribute("data-office-opens");
    addIPhone.phase = "closed";
  }

  async function read(): Promise<void> {
    view = { kind: "loading" };
    try {
      const { home_address } = await fetchJson<{ home_address: string | null }>("/api/machines/home-address", { cache: "no-store" });
      if (closed) return;
      if (home_address !== null) {
        if (continues) rememberHomeOnThisMac(home_address);
        const link = iphoneConnectLink(home_address);
        view = { kind: "code", link, svg: renderSVG(link, { border: IPHONE_CODE_BORDER }) };
        stopWatching?.();
        stopWatching = watchForNewIPhone(name => { view = { kind: "added", name, onThisMac: homeIsOnThisMac(home_address) }; });
        return;
      }
      // The Mac app with the home on this Mac sets up Tailscale itself. Elsewhere, the guide says how.
      if (!await canShareHomeHere()) { view = { kind: "no-address" }; return; }
      if (closed) return;
      if (!await startHomeSharing("iphone")) view = { kind: "share", refused: false };
    } catch {
      view = { kind: "error" };
    }
  }

  async function share(): Promise<void> {
    if (!await startHomeSharing("iphone")) view = { kind: "share", refused: true };
  }

  /** The Mac app opens its share menu. A browser uses its own share, or copies the link. */
  async function sendLink(link: string): Promise<void> {
    const bridge = desktopBridge();
    sent = "";
    try {
      if (typeof bridge?.shareLink === "function") { await bridge.shareLink(); return; }
      if (typeof navigator.share === "function") {
        try { await navigator.share({ url: link }); } catch { /* The person closed the share sheet. */ }
        return;
      }
      if (!await copyToClipboard(link)) { sent = "failed"; return; }
      sent = "copied";
      clearTimeout(sentTimer);
      sentTimer = setTimeout(() => { sent = ""; }, COPIED_MARK_MS);
    } catch {
      sent = "failed";
    }
  }

  onMount(() => { void read(); });
  onDestroy(() => { closed = true; stopWatching?.(); clearTimeout(sentTimer); });
</script>

<dialog use:modal aria-label="Add iPhone" oncancel={event => { event.preventDefault(); close(); }} data-add-iphone>
  <Office {pictureRoot} fadesIn={!continues} page={() => document.querySelector(".page-frame")}>
    {#if view.kind === "loading"}
      <OfficeStep name="iphone-opens" title={TITLE} />
    {:else if view.kind === "code"}
      {@const { link, svg } = view}
      <OfficeStep name="iphone-code" title={TITLE} lead="Open its Camera and point it at this code.">
        <div class="code" role="img" aria-label="Code that connects your iPhone">{@html svg}</div>
        <p class="small">No Regular Staff on your iPhone yet? Scan anyway, or <a href="https://testflight.apple.com/join/xggptFBx" target="_blank" rel="noreferrer">get it on TestFlight</a>. Then scan this code once more in the app.</p>
        {#if sent === "failed"}<p class="office-problem" role="alert">Regular Staff could not send the link. Scan the code instead.</p>{/if}
        {#snippet buttons()}
          <button type="button" class="button button--secondary" onclick={() => void sendLink(link)}><span role="status">{sent === "copied" ? "Link copied" : "Send link instead"}</span></button>
          <button type="button" class="button button--secondary" onclick={close}>Not now</button>
        {/snippet}
      </OfficeStep>
    {:else if view.kind === "added"}
      <OfficeStep name="iphone-added" title="Your iPhone is connected." lead={view.onThisMac ? `It works at home and away, while this ${computer} is awake.` : "It works at home and away."}>
        <OfficeLine state="done">{view.name}</OfficeLine>
        {#snippet buttons()}<button type="button" class="button button--primary" onclick={close}>Done</button>{/snippet}
      </OfficeStep>
    {:else if view.kind === "share"}
      <OfficeStep name="iphone-share" title={TITLE} lead={`Your iPhone reaches this ${computer} through Tailscale. Regular Staff sets it up for you, and restarts once.`}>
        {#if view.refused}<p class="office-problem" role="alert">The app is busy with an update or a change of server. Try again when it is done.</p>{/if}
        {#snippet buttons()}
          <button type="button" class="button button--primary" onclick={() => void share()}>Continue</button>
          <button type="button" class="button button--secondary" onclick={close}>Not now</button>
        {/snippet}
      </OfficeStep>
    {:else if view.kind === "no-address"}
      <OfficeStep name="iphone-no-address" title={TITLE} lead="Your iPhone reaches this home through Tailscale. Set up Tailscale Serve on this home first, then come back here.">
        <p class="small"><a href={TAILSCALE_GUIDE} target="_blank" rel="noreferrer">How to set up Tailscale</a></p>
        {#snippet buttons()}<button type="button" class="button button--primary" onclick={close}>Done</button>{/snippet}
      </OfficeStep>
    {:else}
      <OfficeStep name="iphone-error" title={TITLE}>
        <p class="office-problem" role="alert">Regular Staff cannot reach the server. Check the connection and try again.</p>
        {#snippet buttons()}
          <button type="button" class="button button--primary" onclick={() => void read()}>Try again</button>
          <button type="button" class="button button--secondary" onclick={close}>Not now</button>
        {/snippet}
      </OfficeStep>
    {/if}
  </Office>
</dialog>

<style>
  dialog { width: 100%; max-width: none; height: 100%; max-height: none; margin: 0; padding: 0; border: 0; background: none; color: inherit; }
  dialog::backdrop { background: none; }
  /* The code stays black on white in both appearances, as a camera reads it best. */
  .code { width: 216px; box-sizing: border-box; padding: var(--space-2); border-radius: var(--radius-lg); background: #fff; color: #000; }
  .code :global(svg) { display: block; width: 100%; height: auto; }
  .small { max-width: 380px; margin: var(--space-3) 0 0; color: var(--tone-secondary); font-size: var(--type-small); line-height: 1.45; }
  .small:first-child { margin-top: 0; }
</style>
